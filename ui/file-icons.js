import { icon } from "./common.js";

const fileTypes = {
  javascript: { extensions: "js cjs mjs", colors: ["#f5c90f", "#836208"] },
  typescript: { extensions: "ts cts mts", colors: ["#69aef0", "#2167a6"] },
  react: { extensions: "jsx tsx", colors: ["#61dafb", "#00758c"] },
  html: { extensions: "html htm", colors: ["#f46526", "#b54612"] },
  css: { extensions: "css scss sass less", colors: ["#7ab2ed", "#265d9f"] },
  image: {
    extensions: "avif bmp gif heic ico jpeg jpg png svg tif tiff webp",
    colors: ["#4fc65f", "#247739"],
  },
  git: {
    filenames: ".gitignore .gitattributes .gitmodules .gitkeep",
    colors: ["#f27656", "#b93925"],
  },
  markdown: { extensions: "md markdown mdx", colors: ["#b7b0a1", "#676355"] },
  json: { extensions: "json jsonc", colors: ["#d8ba6a", "#876312"] },
  config: {
    extensions: "ini toml yaml yml",
    filenames: ".editorconfig .env makefile",
    colors: ["#baaad0", "#6d5584"],
  },
  shell: {
    extensions: "sh bash zsh fish",
    filenames: ".bashrc .zshrc",
    colors: ["#a7c080", "#4d6b2d"],
  },
  python: { extensions: "py pyi pyw", colors: ["#73abe2", "#305f91"] },
  rust: {
    extensions: "rs",
    filenames: "cargo.toml cargo.lock",
    colors: ["#eb9b70", "#994d2d"],
  },
  swift: { extensions: "swift", colors: ["#f28d6b", "#a94127"] },
  npm: {
    filenames: "package.json package-lock.json npm-shrinkwrap.json .npmrc",
    colors: ["#f37d88", "#a83140"],
  },
  docker: {
    filenames:
      "dockerfile .dockerignore compose.yaml compose.yml docker-compose.yaml docker-compose.yml",
    colors: ["#74b9ef", "#2b6b99"],
  },
  pdf: { extensions: "pdf", colors: ["#ed827a", "#ac3933"] },
  archive: {
    extensions: "zip 7z rar tar gz tgz bz2 xz",
    colors: ["#c4a585", "#785b43"],
  },
};
const byFilename = new Map();
const byExtension = new Map();
for (const [type, { filenames, extensions }] of Object.entries(fileTypes)) {
  if (filenames)
    for (const name of filenames.split(" ")) byFilename.set(name, type);
  if (extensions)
    for (const extension of extensions.split(" "))
      byExtension.set(extension, type);
}

export function fileIcon(path, fallback = "File") {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1) : "";
  const type =
    byFilename.get(name) ??
    (name.startsWith(".env.") ? "config" : byExtension.get(extension));
  if (!type) return icon(fallback, 16);
  const [dark, light] = fileTypes[type].colors;
  return `<svg class="file-icon" width="16" height="16" fill="currentColor" aria-hidden="true" style="--icon-dark:${dark};--icon-light:${light}"><use href="./file-icons.svg#${type}"></use></svg>`;
}
