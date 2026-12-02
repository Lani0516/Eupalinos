import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

export const assetNames = [
  "NAC-macOS-universal.dmg",
  "NAC.app.tar.gz",
  "NAC.app.tar.gz.sig",
  "latest.json",
];

function versionParts(tag) {
  return /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag)
    ? tag.slice(1).split(".").map(Number)
    : null;
}

export function compareVersions(a, b) {
  const left = versionParts(a);
  const right = versionParts(b);
  if (!left || !right) throw Error("Expected stable release tags");
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

export function stableReleases(releases) {
  return releases
    .filter((r) => !r.draft && !r.prerelease && versionParts(r.tag_name))
    .sort((a, b) => compareVersions(b.tag_name, a.tag_name));
}

export function releaseNotes(repo, version, generated, build) {
  const download = `https://github.com/${repo}/releases/download/v${version}/${assetNames[0]}`;
  return (
    `[Download Eupalinos ${version} for macOS](${download}) · Apple Silicon and Intel · macOS 13+\n\n` +
    "Open the DMG and drag Eupalinos into Applications. Existing installations with the Eupalinos update feed can update in the app. Versions using the retired NAC feed need this one-time manual installation; workspace data is preserved.\n\n" +
    generated.trim() +
    `\n\n<!-- Eupalinos build ${build} -->\n`
  );
}

export function validateManifest(
  manifest,
  { repo, version, build },
  signature,
) {
  const url = `https://github.com/${repo}/releases/download/v${version}/NAC.app.tar.gz`;
  if (manifest.version !== version || manifest.build !== build)
    throw Error("Manifest does not match this release build");
  for (const platform of ["darwin-aarch64", "darwin-x86_64"]) {
    if (
      manifest.platforms?.[platform]?.url !== url ||
      manifest.platforms[platform].signature !== signature
    )
      throw Error("Manifest must reference the signed archive in this release");
  }
}

// The transport is injected by tests so retries and partial uploads can be
// exercised without creating GitHub tags or releases.
export async function publishRelease(info, files, github) {
  const { version, sha, build, notes } = info;
  const tag = "v" + version;
  const releases = await github.list();
  let release = releases.find((r) => r.tag_name === tag);
  const target = await github.tagCommit(tag);
  if (target && target !== sha)
    throw Error("Release tag points to a different commit");
  if (release && !release.draft) {
    const prior = await github.manifest(tag);
    if (prior.version !== version || prior.build !== build)
      throw Error("Version already belongs to a different build");
    return release; // Never overwrite published files or move Latest on a retry.
  }
  if (
    release &&
    (release.target_commitish !== sha ||
      !release.body?.includes(`<!-- Eupalinos build ${build} -->`))
  )
    throw Error("Draft release belongs to a different build");
  if (!release) {
    release = await github.create({
      tag_name: tag,
      target_commitish: sha,
      name: `Eupalinos v${version}`,
      body: notes,
      draft: true,
      prerelease: false,
    });
  }
  // A retry may have rebuilt signatures and archives. Only draft assets may
  // be replaced; the release remains invisible to the updater until complete.
  await github.upload(
    tag,
    files.map((f) => f.path),
  );
  const uploaded = await github.assets(release.id);
  for (const file of files) {
    const asset = uploaded.find((a) => a.name === file.name);
    if (asset?.size !== file.size || asset?.digest !== file.digest)
      throw Error(`Upload verification failed: ${file.name}`);
  }
  const newer = stableReleases(await github.list()).some(
    (r) => compareVersions(r.tag_name, tag) > 0,
  );
  return github.publish(release.id, {
    draft: false,
    body: notes,
    make_latest: newer ? "false" : "true",
  });
}

function gh(args, input) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    input: input === undefined ? undefined : JSON.stringify(input),
    maxBuffer: 16 * 1024 * 1024,
    timeout: 120000,
  });
}

function transport(repo) {
  const api = (path, method = "GET", body) =>
    JSON.parse(
      gh(
        [
          "api",
          `repos/${repo}/${path}`,
          "--method",
          method,
          ...(body === undefined ? [] : ["--input", "-"]),
        ],
        body,
      ),
    );
  const list = (path) =>
    JSON.parse(
      gh([
        "api",
        `repos/${repo}/${path}?per_page=100`,
        "--paginate",
        "--slurp",
      ]),
    ).flat();
  return {
    list: () => list("releases"),
    async tagCommit(tag) {
      // matching-refs returns an empty list for an absent tag without hiding
      // authentication failures as an ordinary 404.
      const refs = api(`git/matching-refs/tags/${tag}`);
      let object = refs.find((r) => r.ref === `refs/tags/${tag}`)?.object;
      for (let depth = 0; object?.type === "tag" && depth < 8; depth++)
        object = api(`git/tags/${object.sha}`).object;
      if (object && object.type !== "commit")
        throw Error("Unsupported release tag target");
      return object?.sha;
    },
    async manifest(tag) {
      const response = await fetch(
        `https://github.com/${repo}/releases/download/${tag}/latest.json`,
        {
          signal: AbortSignal.timeout(30000),
        },
      );
      if (!response.ok)
        throw Error("Published release manifest is unavailable");
      return response.json();
    },
    generate: (body) => api("releases/generate-notes", "POST", body),
    create: (body) => api("releases", "POST", body),
    upload: (tag, paths) =>
      gh(["release", "upload", tag, ...paths, "--repo", repo, "--clobber"]),
    assets: (id) => list(`releases/${id}/assets`),
    publish: (id, body) => api(`releases/${id}`, "PATCH", body),
  };
}

async function main() {
  const env = process.env;
  const info = {
    repo: env.GITHUB_REPOSITORY,
    version: env.NAC_RELEASE_VERSION,
    sha: env.MERGE_SHA,
    build: env.NAC_RELEASE_BUILD,
  };
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(info.repo ?? "") ||
    !versionParts("v" + info.version) ||
    !/^[a-f0-9]{40}$/.test(info.sha ?? "") ||
    info.build !== createHash("sha256").update(info.sha).digest("hex")
  )
    throw Error("Invalid release identity");
  const github = transport(info.repo);
  const [mode, path] = process.argv.slice(2);
  if (mode === "notes") {
    const previous = stableReleases(await github.list()).find(
      (r) => compareVersions(r.tag_name, "v" + info.version) < 0,
    );
    const generated = await github.generate({
      tag_name: "v" + info.version,
      target_commitish: info.sha,
      ...(previous ? { previous_tag_name: previous.tag_name } : {}),
    });
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      releaseNotes(info.repo, info.version, generated.body, info.build),
    );
  } else if (mode === "publish") {
    info.notes = await readFile(env.NAC_RELEASE_NOTES, "utf8");
    const manifest = JSON.parse(
      await readFile(join(path, "latest.json"), "utf8"),
    );
    const signature = (
      await readFile(join(path, "NAC.app.tar.gz.sig"), "utf8")
    ).trim();
    validateManifest(manifest, info, signature);
    const files = await Promise.all(
      assetNames.map(async (name) => {
        const bytes = await readFile(join(path, name));
        return {
          name,
          path: join(path, name),
          size: bytes.length,
          digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
        };
      }),
    );
    const release = await publishRelease(info, files, github);
    console.log("Published " + release.html_url);
  } else throw Error("Expected notes <file> or publish <asset directory>");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
