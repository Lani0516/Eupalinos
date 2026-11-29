import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

// A first-parent history orders merges even if their workflows start out of
// order. GitHub reports the last rebased commit as a rebase merge's merge SHA.
export function releaseVersion(base, history, merged, sha) {
  if (!/^\d+\.\d+\.\d+$/.test(base)) throw Error("Invalid release series");
  const index = history.indexOf(sha);
  if (index < 0) throw Error("Commit is outside the release series on main");
  if (!merged.has(sha)) return null;
  const count = history
    .slice(0, index + 1)
    .filter((id) => merged.has(id)).length;
  const [major, minor, patch] = base.split(".");
  return [major, minor, Number(patch) + count].join(".");
}

const lines = (tool, args) =>
  execFileSync(tool, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
    .trim()
    .split("\n")
    .filter(Boolean);

async function plan() {
  const env = process.env;
  const sha = env.MERGE_SHA;
  if (!/^[0-9a-f]{40}$/.test(sha))
    throw Error("Expected a full main commit SHA");
  const config = JSON.parse(
    execFileSync("git", ["show", sha + ":src-tauri/tauri.conf.json"], {
      encoding: "utf8",
    }),
  );
  const anchor = "refs/tags/nac-ci-base-v" + config.version;
  execFileSync("git", ["merge-base", "--is-ancestor", anchor, "origin/main"]);
  const history = lines("git", [
    "rev-list",
    "--reverse",
    "--first-parent",
    anchor + "..origin/main",
  ]);
  const pulls =
    "repos/" +
    env.GITHUB_REPOSITORY +
    "/pulls?state=closed&base=main&per_page=100";
  let version;
  // A main push can reach Actions just before the merged PR is visible in the API.
  for (const wait of [0, 3000, 7000, 15000]) {
    if (wait) await delay(wait);
    const merged = new Set(
      lines("gh", [
        "api",
        "--paginate",
        pulls,
        "--jq",
        ".[] | select(.merged_at != null) | .merge_commit_sha",
      ]),
    );
    version = releaseVersion(config.version, history, merged, sha);
    if (version) break;
  }
  if (!version) {
    if (env.GITHUB_EVENT_NAME === "workflow_dispatch")
      throw Error("Select a merged PR commit on main");
    console.log("Direct main push with no merged PR. Skipping release.");
    return;
  }
  // Opaque identifier for recognizing a retried build without publishing any private repo metadata.
  const build = createHash("sha256").update(sha).digest("hex");
  const url = new URL(
    "../../download/v" + version + "/latest.json",
    config.plugins.updater.endpoints[0],
  );
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (response.ok) {
    const prior = await response.json();
    if (prior.version !== version || prior.build !== build)
      throw Error("Version already belongs to a different build");
  } else if (response.status !== 404) {
    throw Error("Unable to check the public release: HTTP " + response.status);
  }
  appendFileSync(
    env.GITHUB_OUTPUT,
    `sha=${sha}\nversion=${version}\nbuild=${build}\npackage=${!response.ok}\n`,
  );
  console.log(
    "NAC " +
      version +
      (response.ok ? " is already published." : " is ready to build."),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await plan();
