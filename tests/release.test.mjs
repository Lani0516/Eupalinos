import { test } from "node:test";
import assert from "node:assert/strict";
import { releaseVersion } from "../scripts/ci-release.mjs";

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
