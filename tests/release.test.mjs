import { test } from "node:test";
import assert from "node:assert/strict";
import { releaseVersion } from "../scripts/ci-release.mjs";
import {
  assetNames,
  compareVersions,
  stableReleases,
  releaseNotes,
  validateManifest,
  publishRelease,
} from "../scripts/publish-release.mjs";

test("one patch per merged PR, regardless of rebase commit count, retries or run order", () => {
  const history = ["squash", "direct", "rebased-a", "rebased-b", "merge"];
  const merged = new Set(["merge", "squash", "rebased-b", "another-branch"]);
  const version = (sha) => releaseVersion("0.3.0", history, merged, sha);
  assert.equal(version("merge"), "0.3.3");
  assert.equal(version("squash"), "0.3.1");
  assert.equal(version("rebased-b"), "0.3.2");
  assert.equal(version("rebased-b"), "0.3.2");
  assert.equal(version("direct"), null);
  assert.throws(() => version("another-branch"), /outside/);
  assert.equal(releaseVersion("1.2.8", history, merged, "rebased-b"), "1.2.10");
});

test("release selection uses numeric stable versions and excludes drafts", () => {
  assert.ok(compareVersions("v0.3.10", "v0.3.9") > 0);
  assert.ok(compareVersions("v1.0.0", "v0.99.99") > 0);
  assert.equal(compareVersions("v0.3.10", "v0.3.10"), 0);
  assert.throws(() => compareVersions("v0.3.10-rc.1", "v0.3.10"));
  const releases = [
    { tag_name: "v0.3.9" },
    { tag_name: "v0.3.10" },
    { tag_name: "v0.3.11", draft: true },
    { tag_name: "v1.0.0", prerelease: true },
    { tag_name: "nac-ci-base-v0.3.0" },
  ];
  assert.deepEqual(
    stableReleases(releases).map((r) => r.tag_name),
    ["v0.3.10", "v0.3.9"],
  );
});

const info = {
  repo: "owner/app",
  version: "0.3.11",
  build: "same-build",
  sha: "same-commit",
};
info.notes = releaseNotes(
  info.repo,
  info.version,
  "## What's Changed\n* Fix updates by @author in https://github.com/owner/app/pull/1\n\n## New Contributors\n* @author made their first contribution\n\n**Full Changelog**: https://github.com/owner/app/compare/v0.3.10...v0.3.11",
  info.build,
);

test("release notes keep changes, contributors and migration instructions", () => {
  assert.match(info.notes, /What's Changed/);
  assert.match(info.notes, /New Contributors/);
  assert.match(info.notes, /@author/);
  assert.match(info.notes, /Full Changelog/);
  assert.match(info.notes, /one-time manual installation/);
  assert.match(
    info.notes,
    /releases\/download\/v0.3.11\/NAC-macOS-universal.dmg/,
  );
});

test("the update manifest must bind both architectures to this release's signed archive", () => {
  const asset = {
    url: "https://github.com/owner/app/releases/download/v0.3.11/NAC.app.tar.gz",
    signature: "signature",
  };
  const manifest = {
    version: info.version,
    build: info.build,
    platforms: { "darwin-aarch64": asset, "darwin-x86_64": asset },
  };
  assert.doesNotThrow(() => validateManifest(manifest, info, "signature"));
  assert.throws(
    () =>
      validateManifest(
        { ...manifest, build: "another-build" },
        info,
        "signature",
      ),
    /build/,
  );
  assert.throws(
    () => validateManifest(manifest, info, "wrong-signature"),
    /archive/,
  );
  const otherHost = structuredClone(manifest);
  otherHost.platforms["darwin-x86_64"].url =
    "https://github.com/owner/deleted-repo/releases/download/v0.3.11/NAC.app.tar.gz";
  assert.throws(
    () => validateManifest(otherHost, info, "signature"),
    /archive/,
  );
});

const files = assetNames.map((name, i) => ({
  name,
  path: "/fixture/" + name,
  size: i + 10,
  digest: "sha256:" + i,
}));
function fixture(releases = []) {
  const state = {
    releases,
    uploaded: [],
    tag: null,
    calls: [],
    complete: true,
    prior: { version: info.version, build: info.build },
  };
  const github = {
    list: async () => state.releases,
    tagCommit: async () => state.tag,
    manifest: async () => state.prior,
    create: async (body) => {
      state.calls.push("create");
      assert.equal(body.draft, true);
      const release = {
        ...body,
        id: 123,
        html_url: "https://github.com/owner/app/releases/tag/" + body.tag_name,
      };
      state.releases.push(release);
      return release;
    },
    upload: async (tag, paths) => {
      state.calls.push("upload");
      assert.equal(state.releases.find((r) => r.tag_name === tag).draft, true);
      assert.deepEqual(
        paths,
        files.map((f) => f.path),
      );
      state.uploaded = state.complete ? files : files.slice(0, 2);
    },
    assets: async () => state.uploaded,
    publish: async (id, body) => {
      state.calls.push("publish");
      const release = state.releases.find((r) => r.id === id);
      Object.assign(release, body);
      return release;
    },
  };
  return { state, github };
}

test("publication stays a draft until every uploaded asset has the expected digest", async () => {
  const { state, github } = fixture();
  state.complete = false;
  await assert.rejects(
    publishRelease(info, files, github),
    /Upload verification/,
  );
  assert.equal(state.releases[0].draft, true);
  assert.deepEqual(state.calls, ["create", "upload"]);
  state.complete = true;
  const release = await publishRelease(info, files, github);
  assert.equal(state.releases.length, 1);
  assert.equal(release.draft, false);
  assert.equal(release.make_latest, "true");
  assert.deepEqual(state.calls, ["create", "upload", "upload", "publish"]);
});

test("rebuilding a published release never overwrites its assets or moves Latest", async () => {
  const { state, github } = fixture([{ tag_name: "v0.3.11", draft: false }]);
  await publishRelease(info, files, github);
  assert.deepEqual(state.calls, []);
  state.prior.build = "different-build";
  await assert.rejects(publishRelease(info, files, github), /different build/);
  assert.deepEqual(state.calls, []);
});

test("an out-of-order older build cannot replace a newer Latest release", async () => {
  const { github } = fixture([{ tag_name: "v0.3.12", draft: false }]);
  const release = await publishRelease(info, files, github);
  assert.equal(release.make_latest, "false");
});

test("tag or draft collisions stop publication before an upload", async () => {
  const { state, github } = fixture();
  state.tag = "another-commit";
  await assert.rejects(publishRelease(info, files, github), /different commit/);
  assert.deepEqual(state.calls, []);
  state.tag = null;
  state.releases.push({
    tag_name: "v0.3.11",
    draft: true,
    target_commitish: info.sha,
    body: "different draft",
  });
  await assert.rejects(publishRelease(info, files, github), /different build/);
  assert.deepEqual(state.calls, []);
});
