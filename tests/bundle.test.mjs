import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import { fileIcon } from "../ui/file-icons.js";

test("the initial UI excludes deferred editors, terminal and Markdown engines", async () => {
  const files = await readdir("dist");
  const { outputs } = JSON.parse(
    await readFile(".context/ui-metafile.json", "utf8"),
  );
  const eager = new Set();
  function visit(path) {
    if (eager.has(path)) return;
    assert.ok(outputs[path], `Missing bundle metadata: ${path}`);
    eager.add(path);
    for (const edge of outputs[path].imports)
      if (!edge.external && edge.kind === "import-statement") visit(edge.path);
  }
  // A shared chunk used only by lazy screens is not an initial download. Follow
  // actual static import edges, preserving the same 110 KiB startup budget.
  visit("dist/main.js");
  const initial = await Promise.all([...eager].map((f) => stat(f)));
  assert.ok(
    initial.reduce((n, f) => n + f.size, 0) < 110 * 1024,
    "eager JS must stay below 110 KiB",
  );
  const inputs = new Set(
    [...eager].flatMap((path) => Object.keys(outputs[path].inputs)),
  );
  for (const name of [
    "ui/terminal.js",
    "ui/markdown.js",
    "ui/prompt-editor.js",
    "ui/attachments.js",
  ])
    assert.ok(!inputs.has(name), `${name} must stay lazy`);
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

test("file type icons resolve to local SVG symbols in the build", async () => {
  const sprite = await readFile("dist/file-icons.svg", "utf8");
  for (const [path, type] of [
    ["dist/chunk.mjs", "javascript"],
    ["src/index.d.TS", "typescript"],
    ["src/view.tsx", "react"],
    ["public/icon.SVG", "image"],
    ["index.html", "html"],
    ["nested/.gitignore", "git"],
    ["nested/.env.local", "config"],
    ["nested/package.json", "npm"],
  ]) {
    assert.ok(fileIcon(path).includes(`href="./file-icons.svg#${type}"`), path);
    assert.ok(sprite.includes(`<symbol id="${type}"`), type);
  }
});
