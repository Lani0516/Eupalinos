import { L, t } from "./locale.js";
import { $, esc, icon, button, call } from "./common.js";

let revision = 0;
export function remoteHome(s) {
  $("#view").innerHTML =
    `<div class="chat-empty"><span class="remote-glyph">${icon("FolderGit2", 32)}</span><h1>${esc(s.space.name)}</h1><p class="chat-scope">${icon("Unplug", 14)} ${esc(s.root.host)}</p><code class="remote-location">${esc(s.root.path)}</code><button class="secondary" data-action="remote-expand">${icon("SquareTerminal", 15)} ${t("Open remote terminal")}</button></div>`;
}
export function newTree() {
  return { pages: new Map(), expanded: new Set([""]), filter: "" };
}
export async function remoteInspector(s) {
  const n = ++revision,
    root = s.root.id;
  const current = () => n === revision && s.root?.id === root;
  const tree = (s.remoteTree ??= newTree());
  $("#githead").innerHTML =
    `<span class="branch-label" title="${esc(s.root.host + ":" + s.root.path)}">${icon("Unplug", 15)}${esc(s.root.host)}</span>${button("remote-reconnect", "RefreshCw", "Reconnect SSH")}${button("right", "PanelRight", "Hide inspector")}`;
  $("#inspect-tabs").innerHTML =
    `<button data-action="panel" data-id="files" class="pane-tab ${s.panel !== "changes" ? "on" : ""}">${t("All files")}</button><button data-action="panel" data-id="changes" class="pane-tab ${s.panel === "changes" ? "on" : ""}">${t("Changes")}</button><span class="spacer"></span>${button("refresh", "RefreshCw", "Refresh remote files")}`;
  const body = $("#inspect-content");
  const notice = (msg) =>
    `<div class="side-empty">${icon("Unplug", 20)}<span>${esc(t(msg))}</span></div>`;
  if (!s.connected) {
    body.innerHTML = notice(
      s.connectMessage || "Connecting in the SSH terminal…",
    );
    return;
  }
  try {
    if (s.panel === "changes") {
      const result = await call("remote_status", { root });
      if (!current()) return;
      body.innerHTML =
        result.items
          .map(
            (f) =>
              `<button class="inspect-line" data-action="${f.status === "??" ? "remote-file" : "remote-diff"}" data-path="${esc(f.path)}">${icon("FileDiff", 14)}<span>${esc(f.path)}</span><b class="tag">${esc(f.status.trim())}</b></button>`,
          )
          .join("") || notice("Working tree is clean");
      return;
    }
    // Refresh only visible directory pages. A file selection reuses existing listings.
    const visible = [...tree.expanded].filter((p) => !tree.pages.has(p));
    for (const path of visible) {
      const page = await call("remote_list", { root, path });
      if (!current()) return;
      tree.pages.set(path, page);
    }
    const base = s.root.path.split("/").filter(Boolean).pop() || "/";
    body.innerHTML = `<div class="directory-path" title="${esc(s.root.path)}">${icon("FolderOpen", 14)}<span>${esc(base)}</span></div><input class="filter-input" id="remote-filter" placeholder="${t("Filter expanded folders…")}" aria-label="Filter expanded folders"><div id="remote-entries" role="tree"></div>`;
    function draw() {
      tree.filter = $("#remote-filter").value;
      const q = tree.filter.toLowerCase();
      function directory(parent, depth) {
        const page = tree.pages.get(parent);
        if (!page) return "";
        let html = page.items
          .map((f) => {
            const dir = f.kind === "dir",
              p = [parent, f.name].filter(Boolean).join("/"),
              open = tree.expanded.has(p);
            const nested = dir && open ? directory(p, depth + 1) : "";
            if (q && !f.name.toLowerCase().includes(q) && !nested) return "";
            return `<button role="treeitem" aria-level="${depth + 1}" ${dir ? `aria-expanded="${open}"` : ""} class="inspect-line tree-row ${s.file?.path === p && s.screen === "file" ? "active-row" : ""}" style="--depth:${Math.min(depth, 8)}" data-action="${dir ? "remote-dir" : "remote-file"}" data-path="${esc(p)}" title="${esc(p)}" ${f.kind === "link" ? "disabled" : ""}>${dir ? icon(open ? "ChevronDown" : "ChevronRight", 11) : '<i class="tree-indent"></i>'}${icon(dir ? (open ? "FolderOpen" : "Folder") : f.kind === "link" ? "ExternalLink" : "File", 14)}<span>${esc(f.name)}</span></button>${nested}`;
          })
          .join("");
        if (page.more)
          html += `<button class="text-button" data-action="remote-more" data-path="${esc(parent)}">Load more files</button>`;
        return html;
      }
      $("#remote-entries").innerHTML =
        directory("", 0) || '<div class="side-empty">No files to display</div>';
    }
    $("#remote-filter").value = tree.filter;
    $("#remote-filter").oninput = draw;
    draw();
  } catch (e) {
    if (current()) body.innerHTML = notice(String(e));
  }
}
