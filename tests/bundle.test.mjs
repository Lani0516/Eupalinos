import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";

test("the initial UI excludes terminal and Markdown engines", async () => {
  const files = await readdir("dist");
  const chunks = files.filter((f) => /^chunk-.*\.js$/.test(f));
  const initial = await Promise.all(
    ["main.js", ...chunks].map((f) => stat("dist/" + f)),
  );
  assert.ok(
    initial.reduce((n, f) => n + f.size, 0) < 110 * 1024,
    "eager JS must stay below 110 KiB",
  );
  assert.equal(files.filter((f) => /^terminal-.*\.js$/.test(f)).length, 1);
  assert.equal(files.filter((f) => /^markdown-.*\.js$/.test(f)).length, 1);
  const html = await readFile("dist/index.html", "utf8");
  assert.doesNotMatch(html, /https?:\/\/|terminal-.*\.js|markdown-.*\.js/);
});
test("native bridge is limited to the project window", async () => {
  const cap = JSON.parse(
    await readFile("src-tauri/capabilities/main.json", "utf8"),
  );
  assert.deepEqual(cap.windows, ["main"]);
  assert.equal(cap.remote, undefined);
  assert.ok(
    !cap.permissions.some((p) => p.startsWith("shell:") || p.startsWith("fs:")),
  );
});

test("every in-app dropdown uses the themed list", async () => {
  const assets = (await readdir("ui")).filter((name) =>
    /\.(?:html|js)$/.test(name),
  );
  for (const name of assets) {
    const source = await readFile("ui/" + name, "utf8");
    assert.doesNotMatch(
      source,
      /<select(?:\s|>)|createElement\(\s*["']select["']/i,
      name,
    );
  }
});
