import { t } from "./locale.js";
import { $, esc, icon, button, call } from "./common.js";
import { fileIcon } from "./file-icons.js";
import { loadTree, treeRows } from "./file-tree.js";
import { inspectorTabs } from "./review.js";

let revision = 0;
export function remoteHome(s) {
  $("#view").innerHTML =
    `<div class="chat-empty"><span class="remote-glyph">${icon("FolderGit2", 32)}</span><h1>${esc(s.space.name)}</h1><p class="chat-scope">${icon("Unplug", 14)} ${esc(s.root.host)}</p><code class="remote-location">${esc(s.root.path)}</code><button class="secondary" data-action="remote-expand">${icon("SquareTerminal", 15)} ${t("Open remote terminal")}</button></div>`;
}
export async function remoteInspector(s) {
  const n = ++revision,
    root = s.root.id;
  const current = () => n === revision && s.root?.id === root;
  const tree = s.tree;
  $("#githead").innerHTML =
    `<span class="branch-label" title="${esc(s.root.host + ":" + s.root.path)}">${icon("Unplug", 15)}${esc(s.root.host)}</span>${button("remote-reconnect", "RefreshCw", "Reconnect SSH")}`;
  inspectorTabs(s);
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
              `<button class="inspect-line" data-action="${f.status === "??" ? "remote-file" : "remote-diff"}" data-path="${esc(f.path)}">${fileIcon(f.path, "FileDiff")}<span>${esc(f.path)}</span><b class="tag">${esc(f.status.trim())}</b></button>`,
          )
          .join("") || notice("Working tree is clean");
      return;
    }
    // Refresh only visible directory pages. A file selection reuses existing listings.
    await loadTree(tree, root, "remote_list", current);
    if (!current()) return;
    body.innerHTML = `<div id="remote-entries" role="tree">${treeRows(tree, s.screen === "file" ? s.file?.path : null, "remote-")}</div>`;
  } catch (e) {
    if (current()) body.innerHTML = notice(String(e));
  }
}
