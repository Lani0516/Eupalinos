import { call, esc, icon } from "./common.js";
import { fileIcon } from "./file-icons.js";
import { L } from "./locale.js";

export function newTree() {
  return {
    pages: new Map(),
    expanded: new Set([""]),
    filter: "",
    searchOpen: false,
  };
}

export async function loadTree(tree, root, list, current) {
  for (const path of tree.expanded) {
    if (tree.pages.has(path)) continue;
    if (path) {
      const parts = path.split("/"),
        name = parts.pop();
      const parent = tree.pages.get(parts.join("/"));
      if (!parent?.items.some((f) => f.kind === "dir" && f.name === name))
        continue;
    }
    let page;
    try {
      page = await call(list, { root, path });
    } catch (error) {
      if (!path) throw error;
      page = { items: [], error: String(error) };
    }
    if (!current()) return;
    tree.pages.set(path, page);
  }
}

export function treeRows(tree, selectedPath, prefix = "") {
  const q = tree.filter.toLowerCase();
  function directory(parent, depth) {
    const page = tree.pages.get(parent);
    if (!page) return "";
    if (page.error)
      return `<div class="hint" role="status">${esc(page.error)}</div>`;
    let html = page.items
      .map((f) => {
        const dir = f.kind === "dir",
          path = parent ? parent + "/" + f.name : f.name,
          open = dir && tree.expanded.has(path),
          selected = selectedPath === path;
        const nested = open ? directory(path, depth + 1) : "";
        if (q && !f.name.toLowerCase().includes(q) && !nested) return "";
        const chevron = dir
          ? icon(open ? "ChevronDown" : "ChevronRight", 11)
          : '<i class="tree-indent"></i>';
        const glyph = dir
          ? icon(open ? "FolderOpen" : "Folder", 16)
          : f.kind === "link"
            ? icon("ExternalLink", 16)
            : fileIcon(f.name);
        return `<button role="treeitem" aria-level="${depth + 1}" ${dir ? `aria-expanded="${open}"` : ""} ${selected ? 'aria-current="true"' : ""} class="inspect-line tree-row${selected ? " active-row" : ""}" style="--depth:${Math.min(depth, 8)}" data-action="${prefix}${dir ? "dir" : "file"}" data-path="${esc(path)}" title="${esc(path)}" ${f.kind === "link" ? "disabled" : ""}>${chevron}${glyph}<span>${esc(f.name)}</span></button>${nested}`;
      })
      .join("");
    if (page.more)
      html += `<button class="text-button" data-action="${prefix}more" data-path="${esc(parent)}">${L("Load more files", "載入更多檔案")}</button>`;
    return html;
  }
  return (
    directory("", 0) ||
    `<div class="side-empty">${L("No files to display", "沒有可顯示的檔案")}</div>`
  );
}
