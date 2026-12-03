import { L, t } from "./locale.js";
import { $, button, call, esc, icon, row } from "./common.js";
import { fileIcon } from "./file-icons.js";
import { loadTree, treeRows } from "./file-tree.js";
export function fileRows(items, action, status = false, selectedPath) {
  return items
    .map((item) => {
      const path = status ? item.path : item;
      const slash = path.lastIndexOf("/");
      const tag = status ? item.status.trim() : "";
      const selected = selectedPath === path;
      return `<button class="inspect-line${selected ? " active-row" : ""}"${selected ? ' aria-current="true"' : ""} data-action="${action}" data-path="${esc(path)}" title="${esc(path)}">${fileIcon(path, status ? "FileDiff" : "File")}<span><span class="file-path">${esc(path.slice(0, slash + 1))}</span>${esc(path.slice(slash + 1))}</span>${tag ? `<b class="tag ${tag.includes("D") ? "removed" : ""}">${esc(tag)}</b>` : ""}</button>`;
    })
    .join("");
}
export const empty = (glyph, text) =>
  `<div class="side-empty">${icon(glyph, 21)}<span>${esc(t(text))}</span></div>`;
export function inspectorTabs(s) {
  const bar = $("#inspect-tabs");
  bar.hidden = Boolean(s.space?.archived);
  if (bar.hidden) return;
  const remote = s.root?.kind === "ssh";
  const canSearch = s.root && s.panel === "files" && (!remote || s.connected);
  const searching = Boolean(canSearch && s.tree.searchOpen);
  const panels = $("#inspect-panels");
  panels.hidden = searching;
  const tabs = [
    ["files", "All files"],
    ["changes", "Changes"],
  ];
  if (!remote) tabs.push(["checks", "Checks"]);
  const focusedPanel =
    panels.contains(document.activeElement) &&
    document.activeElement.dataset.id;
  panels.innerHTML = tabs
    .map(([id, label]) => {
      const path =
        id === "files" && s.root ? ` title="${esc(s.root.path)}"` : "";
      const count =
        !remote && id === "changes" && s.changes?.items.length
          ? `<small>${s.changes.items.length}</small>`
          : "";
      return `<button class="pane-tab ${s.panel === id ? "on" : ""}" data-action="panel" data-id="${id}" aria-pressed="${s.panel === id}"${path}>${t(label)}${count}</button>`;
    })
    .join("");
  if (focusedPanel && !panels.hidden)
    panels
      .querySelector(`[data-id="${CSS.escape(focusedPanel)}"]`)
      ?.focus({ preventScroll: true });
  const hint = t(remote ? "Filter expanded folders…" : "Find file…");
  const input = $("#file-filter");
  input.hidden = !searching;
  input.placeholder = hint;
  input.setAttribute("aria-label", hint);
  if (input.value !== s.tree.filter) input.value = s.tree.filter;
  const actions = $("#inspect-actions");
  const focused =
    actions.contains(document.activeElement) &&
    document.activeElement.dataset.action;
  actions.innerHTML =
    (canSearch
      ? button(
          "toggle-file-search",
          searching ? "X" : "Search",
          searching ? L("Close file search", "關閉檔案搜尋") : hint,
          `aria-controls="file-filter" aria-expanded="${searching}"`,
        )
      : "") +
    button(
      "refresh",
      "RefreshCw",
      remote ? "Refresh remote files" : "Refresh workspace files",
    );
  if (focused)
    actions
      .querySelector(`[data-action="${focused}"]`)
      ?.focus({ preventScroll: true });
}
let epoch = 0;
export async function inspector(s) {
  const token = ++epoch,
    root = s.root?.id;
  inspectorTabs(s);
  if (s.space?.archived) {
    $("#githead").textContent = s.root?.branch || t("Source control");
    $("#inspect-content").innerHTML = empty(
      "Archive",
      L(
        "Restore this workspace to open its files.",
        "還原工作區即可開啟檔案。",
      ),
    );
    return;
  }
  $("#githead").innerHTML =
    `<span class="branch-label">${icon("GitBranch", 15)}${esc(s.root?.branch || t("Source control"))}</span>${root ? button("gitmenu", "Ellipsis", "Git actions", 'aria-haspopup="menu" aria-expanded="false"') : ""}`;
  const el = $("#inspect-content");
  if (!root) {
    el.innerHTML = empty("FolderGit2", "Open a workspace to see its files");
    return;
  }
  if (s.panel === "changes") {
    const selected =
      s.screen === "file" && s.file?.kind === "diff" ? s.file.path : undefined;
    el.innerHTML = !s.changes
      ? empty("GitCompareArrows", "Reading workspace changes…")
      : s.changes?.error
        ? empty("CircleHelp", s.changes.error)
        : fileRows(s.changes?.items || [], "diff", true, selected) ||
          empty("GitCompareArrows", "Working tree is clean");
    if (s.changes?.truncated)
      el.insertAdjacentHTML(
        "beforeend",
        '<div class="hint">Showing the first changes.</div>',
      );
  } else if (s.panel === "files") {
    const tree = s.tree;
    if (el.dataset.filesRoot !== root || !el.querySelector("#file-results")) {
      el.innerHTML = '<div id="file-results"></div>';
      el.dataset.filesRoot = root;
    }
    const results = $("#file-results");
    const current = () =>
      token === epoch && s.tree === tree && s.root?.id === root;
    const selected =
      s.screen === "file" && s.file?.kind === "file" ? s.file.path : undefined;
    try {
      if (!tree.filter) {
        await loadTree(tree, root, "list_directory", current);
        if (!current()) return;
        results.setAttribute("role", "tree");
        results.innerHTML = treeRows(tree, selected);
      } else {
        const result = await call("files", { root, query: tree.filter });
        if (!current()) return;
        results.removeAttribute("role");
        results.innerHTML =
          (fileRows(result.items, "file", false, selected) ||
            empty("Search", "No matching files")) +
          (result.truncated
            ? '<div class="hint">Type to narrow the results.</div>'
            : "");
      }
    } catch (error) {
      if (current()) results.textContent = String(error);
    }
  } else {
    const [notes, artifacts] = await Promise.all([
      call("notes", { root }),
      s.settings.artifacts === "off"
        ? Promise.resolve([])
        : call("artifacts", { root }),
    ]);
    if (token !== epoch || s.root?.id !== root) return;
    const list = notes
      .map(
        (n) =>
          `<div class="note">${button("toggle-note", n.done ? "CircleCheck" : "Circle", "Toggle completion", `data-id="${esc(n.id)}"`)}<div class="${n.done ? "done" : ""}">${n.path ? `<button data-action="diff" data-path="${esc(n.path)}">${esc(n.path)} · ${n.line}</button><br>` : ""}${esc(n.body)}</div></div>`,
      )
      .join("");
    el.innerHTML =
      row("todo", "Plus", "Add a todo") +
      row("review-comments", "MessageSquare", "Send open feedback to chat") +
      row("checkpoints", "History", "Checkpoints") +
      list +
      (artifacts.length
        ? `<div class="subhead">${t("Artifacts")}</div>` +
          artifacts
            .map((n) =>
              row(
                "artifact-open",
                "ExternalLink",
                n,
                "",
                `data-name="${esc(n)}"`,
              ),
            )
            .join("")
        : "") +
      (s.root?.repo ? row("github-items", "Github", t("Issues & PRs")) : "");
  }
}
