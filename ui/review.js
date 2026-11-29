import { L, t } from "./locale.js";
import { $, button, call, esc, icon, row } from "./common.js";
export function fileRows(items, action, status = false, selectedPath) {
  return items
    .map((item) => {
      const path = status ? item.path : item;
      const slash = path.lastIndexOf("/");
      const tag = status ? item.status.trim() : "";
      const selected = selectedPath === path;
      return `<button class="inspect-line${selected ? " active-row" : ""}"${selected ? ' aria-current="true"' : ""} data-action="${action}" data-path="${esc(path)}" title="${esc(path)}">${icon(status ? "FileDiff" : "File", 14)}<span><span class="file-path">${esc(path.slice(0, slash + 1))}</span>${esc(path.slice(slash + 1))}</span>${tag ? `<b class="tag ${tag.includes("D") ? "removed" : ""}">${esc(tag)}</b>` : ""}</button>`;
    })
    .join("");
}
const empty = (glyph, text) =>
  `<div class="side-empty">${icon(glyph, 21)}<span>${esc(t(text))}</span></div>`;
let epoch = 0;
export async function inspector(s) {
  const token = ++epoch,
    root = s.root?.id;
  if (s.space?.archived) {
    $("#githead").textContent = s.root?.branch || t("Source control");
    $("#inspect-tabs").innerHTML = "";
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
  $("#inspect-tabs").innerHTML =
    [
      ["files", "All files"],
      ["changes", "Changes"],
      ["checks", "Checks"],
    ]
      .map(
        ([id, title]) =>
          `<button class="pane-tab ${s.panel === id ? "on" : ""}" data-action="panel" data-id="${id}">${t(title)}${id === "changes" && s.changes?.items.length ? `<small>${s.changes.items.length}</small>` : ""}</button>`,
      )
      .join("") + button("refresh", "RefreshCw", "Refresh workspace files");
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
    if (el.dataset.filesRoot !== root || !el.querySelector("#file-filter")) {
      el.innerHTML =
        '<input id="file-filter" class="filter-input"><div id="file-results"></div>';
      el.dataset.filesRoot = root;
    }
    const input = $("#file-filter"),
      results = $("#file-results");
    input.placeholder = t("Find file…");
    input.setAttribute("aria-label", t("Filter files"));
    let revision = 0;
    if (input.value !== (s.fileQuery || "")) input.value = s.fileQuery || "";
    const current = (rev) =>
      token === epoch && rev === revision && s.root?.id === root;
    const load = async () => {
      const rev = ++revision;
      s.fileQuery = input.value;
      try {
        const result = await call("files", { root, query: input.value });
        if (!current(rev)) return;
        const selected =
          s.screen === "file" && s.file?.kind === "file"
            ? s.file.path
            : undefined;
        results.innerHTML =
          (fileRows(result.items, "file", false, selected) ||
            empty("Search", "No matching files")) +
          (result.truncated
            ? '<div class="hint">Type to narrow the results.</div>'
            : "");
      } catch (error) {
        if (current(rev)) results.textContent = String(error);
      }
    };
    input.oninput = load;
    await load();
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
const color = (l) =>
  l.startsWith("@@")
    ? "hunk"
    : l.startsWith("+")
      ? "add"
      : l.startsWith("-")
        ? "del"
        : "";
export function lines(text, isDiff = false, readOnly = false, page = 0) {
  let line = 0,
    oldLine = 0;
  return text
    .split("\n")
    .slice(0, (page + 1) * 250)
    .map((l, i) => {
      let display = i + 1,
        side = "new";
      if (isDiff) {
        const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
        if (h) {
          oldLine = Number(h[1]);
          line = Number(h[2]);
          display = "";
        } else if (l.startsWith("+++") || l.startsWith("---")) display = "";
        else if (l.startsWith("+")) display = line++;
        else if (l.startsWith("-")) {
          display = oldLine++;
          side = "old";
        } else if (l.startsWith(" ")) {
          display = line++;
          oldLine++;
        } else display = "";
      }
      if (i < page * 250) return "";
      const control =
        display !== "" && !readOnly
          ? `<button class="num" title="Add review comment" data-action="comment" data-side="${side}" data-line="${display}">${display}</button>`
          : `<span class="num">${display}</span>`;
      return `<div class="code-line ${isDiff ? color(l) : ""}">${control}<span>${esc(l)}</span></div>`;
    })
    .join("");
}
export async function fileView(s, v, tokenValid) {
  const data =
    v.kind === "snapshot"
      ? await call("checkpoint_diff", { root: s.root.id, id: v.id })
      : await call(v.kind, {
          root: s.root.id,
          path: v.path,
          scope: v.scope || "branch",
          commit: v.commit,
        });
  if (!tokenValid()) return;
  const isRemote = v.kind.startsWith("remote_");
  const isDiff = !(v.kind === "file" || v.kind === "remote_file");
  let scopes = "";
  if (v.kind === "diff") {
    scopes = `<select id="diff-scope" aria-label="Diff scope">${[["branch", "Branch changes"], ["working", "Working tree"], ["staged", "Staged"], ...(v.commit ? [["commit", "Selected commit"]] : [])].map(([scope, l]) => `<option value="${scope}" ${(v.scope || "branch") === scope ? "selected" : ""}>${t(l)}</option>`).join("")}</select>`;
  }
  const pages = Math.ceil((data.text || "").split("\n").length / 250);
  const page = Math.min(v.page || 0, Math.max(0, pages - 1));
  const paging =
    pages > 1
      ? `<span class="micro">${page + 1} / ${pages}</span>${button("page-prev", "ArrowLeft", "Previous page", page ? "" : "disabled")}${button("page-next", "ArrowRight", "Next page", page + 1 < pages ? "" : "disabled")}`
      : "";
  $("#view").innerHTML =
    `<div class="fhead">${button("chat", "ArrowLeft", "Return to chat")}<strong>${esc(v.path || "Checkpoint diff")}</strong><span class="spacer"></span>${paging}${scopes}${v.kind === "file" && !data.binary && !data.truncated ? button("edit-file", "Pencil", "Edit file") : ""}${v.path && !isRemote ? button("reveal", "ExternalLink", "Reveal file in Finder") : ""}</div>${data.binary ? empty("File", "Binary file") : data.text ? `<div class="file-code">${lines(data.text, isDiff, isRemote || v.kind === "snapshot", page)}</div>` : empty("FileDiff", "No changes in this view")}${data.truncated ? '<p class="hint">Preview limited to 256 KiB.</p>' : ""}`;
}
