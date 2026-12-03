import { esc, icon, call, row, formDialog } from "./common.js";
import { L, t } from "./locale.js";
import { listKeys } from "./picker.js";

function searchDialog(title, placeholder, inputId, resultId) {
  const dialog = formDialog(`
    <div class="quick-palette">
      <header class="palette-head">
        ${icon("Search", 19)}
        <label class="sr-only" id="dialog-title" for="${inputId}">${title}</label>
        <input id="${inputId}" type="search" placeholder="${placeholder}" aria-controls="${resultId}" autocomplete="off" spellcheck="false" autofocus>
        <button type="button" class="palette-escape" data-action="dismiss" aria-label="${t("Close")}" title="${t("Close")}">Esc</button>
      </header>
      <div class="palette-results" id="${resultId}"></div>
      <div class="palette-keys"><span><kbd>↑</kbd><kbd>↓</kbd>${L("Navigate", "移動")}</span><span><kbd>↵</kbd>${L("Open", "開啟")}</span></div>
      <span class="sr-only" role="status"></span>
    </div>`);
  const input = dialog.querySelector("input");
  const results = dialog.querySelector(".palette-results");
  const status = dialog.querySelector("[role=status]");
  dialog.querySelector("form").onkeydown = (e) =>
    listKeys(e, input, [...results.querySelectorAll("[data-action]")]);
  function show(html, count) {
    const message = count
      ? L(`${count} results`, `${count} 個結果`)
      : t("No matches.");
    results.innerHTML =
      html ||
      `<div class="palette-empty">${icon("Search", 22)}<strong>${message}</strong>${input.value ? `<button type="button" class="secondary" data-clear>${L("Clear search", "清除搜尋")}</button>` : ""}</div>`;
    results.scrollTop = 0;
    status.textContent = message;
    const clear = results.querySelector("[data-clear]");
    if (clear)
      clear.onclick = () => {
        input.value = "";
        input.focus();
        input.dispatchEvent(new Event("input"));
      };
  }
  return { dialog, input, results, show, status };
}

function group(label, rows) {
  return rows.length
    ? `<section><h3>${label}</h3>${rows.join("")}</section>`
    : "";
}

export function searchForm(S) {
  const { input, show } = searchDialog(
    t("Search"),
    L(
      "Search workspaces, branches, chats or commands…",
      "搜尋工作區、分支、聊天或指令⋯",
    ),
    "query",
    "results",
  );
  const locations = [];
  const repos = new Map(S.repos.map((r) => [r.id, r]));
  const spaces = new Map(S.spaces.map((w) => [w.id, w]));
  const roots = new Map(S.roots.map((r) => [r.id, r]));
  const listed = new Set();
  function addLocation(root, chat) {
    const space = spaces.get(root?.space);
    if (!space) return;
    const label = chat
      ? chat.name === "New chat"
        ? t("New chat")
        : chat.name
      : space.name;
    const detail = [
      chat && space.name,
      repos.get(root.repo)?.name || root.host,
      root.branch,
    ]
      .filter(Boolean)
      .join(" · ");
    const recent = !chat && !listed.has(space.id);
    listed.add(space.id);
    locations.push({
      key: (label + " " + detail).toLocaleLowerCase(),
      recent,
      space,
      root,
      chat,
      label,
      detail,
    });
  }
  for (const r of S.roots) addLocation(r);
  for (const c of S.chats) addLocation(roots.get(c.root), c);
  const rank = new Map(S.spaces.map((w, i) => [w.id, i]));
  locations.sort((a, b) => rank.get(a.space.id) - rank.get(b.space.id));
  const fill = () => {
    const q = input.value.trim().toLocaleLowerCase();
    const matches = locations.filter((item) =>
      q ? item.key.includes(q) : item.recent && !item.space.archived,
    );
    const visible = q ? matches : matches.slice(0, 6);
    const workspaces = [],
      chats = [],
      commands = [];
    for (const { space, root, chat, label, detail } of visible) {
      const list = chat ? chats : workspaces;
      list.push(
        `<button type="button" class="menu-row search-location" data-action="space" data-id="${esc(space.id)}" data-root="${esc(root.id)}" data-chat="${esc(chat?.id)}" title="${esc([label, detail].filter(Boolean).join(" · "))}">${icon(space.archived ? "Archive" : chat ? "MessageSquare" : "GitBranch")}<span><strong>${esc(label)}</strong><small>${esc(detail)}</small></span></button>`,
      );
    }
    for (const [act, glyph, title] of [
      ["create", "Plus", "New workspace"],
      ["add-project", "FolderOpen", "Add project"],
      ["preferences", "Settings2", "Settings"],
      ["archive", "Archive", "Archived workspaces"],
    ])
      if (
        [title, t(title)].some((label) => label.toLocaleLowerCase().includes(q))
      )
        commands.push(row(act, glyph, title));
    show(
      group(t(q ? "Workspaces" : "Recent workspaces"), workspaces) +
        group(L("Chats", "聊天"), chats) +
        group(L("Commands", "指令"), commands),
      visible.length + commands.length,
    );
  };
  input.oninput = fill;
  fill();
}
export function filesPrompt(root) {
  const label = L("Search workspace files…", "搜尋工作區檔案⋯");
  const { dialog, input, results, show, status } = searchDialog(
    t("Reference a file"),
    label,
    "pick-file",
    "pick-results",
  );
  let seq = 0;
  async function loadFiles() {
    const n = ++seq;
    results.setAttribute("aria-busy", "true");
    results.textContent = status.textContent = L("Searching…", "搜尋中⋯");
    try {
      const result = await call("files", { root, query: input.value });
      if (n !== seq || !input.isConnected || !dialog.open) return;
      const rows = result.items
        .slice(0, 70)
        .map((p) =>
          row(
            "pick-path",
            "File",
            p,
            "",
            `data-path="${esc(p)}" title="${esc(p)}"`,
          ),
        );
      show(rows.join(""), rows.length);
    } catch (e) {
      if (n === seq && dialog.open && input.isConnected)
        results.textContent = status.textContent = t(String(e));
    } finally {
      if (n === seq) results.removeAttribute("aria-busy");
    }
  }
  input.oninput = loadFiles;
  loadFiles();
}
