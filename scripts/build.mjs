import { build } from "esbuild";
import { mkdir, copyFile, readdir, unlink } from "node:fs/promises";

await mkdir("dist", { recursive: true });
for (const name of await readdir("dist")) {
  if (
    /^(chunk|markdown|terminal|settings|project-picker|workspace-form|workspace-close|model-picker|quick-search|workspace-menu|transcript|file-view)-[A-Z0-9]+\.js$/.test(
      name,
    )
  )
    await unlink(`dist/${name}`);
}
await Promise.all(
  ["index.html", "style.css", "surfaces.css", "file-icons.svg"].map((name) =>
    copyFile(`ui/${name}`, `dist/${name}`),
  ),
);
await mkdir("dist/brands", { recursive: true });
for (const file of await readdir("ui/brands"))
  await copyFile("ui/brands/" + file, "dist/brands/" + file);
await copyFile("src-tauri/icons/eupalinos.svg", "dist/eupalinos.svg");
await copyFile("node_modules/@xterm/xterm/css/xterm.css", "dist/terminal.css");
await build({
  entryPoints: { main: "ui/main.js" },
  bundle: true,
  splitting: true,
  format: "esm",
  outdir: "dist",
  minify: true,
  target: "safari15.5",
  legalComments: "eof",
});
