import { esc, icon, call, row, modal } from "./common.js";
import { L, t } from "./locale.js";
import { listKeys } from "./picker.js";

export function searchForm(S) {
  const d = modal(
    "Search",
    `<input id="query" type="search" placeholder="${L("Search workspaces, branches, chats or commands…", "搜尋工作區、分支、聊天或指令⋯")}" aria-label="${t("Search")}" autofocus><div id="results"></div>`,
  );
  const input = d.querySelector("#query"),
    results = d.querySelector("#results");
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
    const items = locations
      .filter((item) => (q ? item.key.includes(q) : item.recent))
      .map(
        ({ space, root, chat, label, detail }) =>
          `<button type="button" class="menu-row search-location" data-action="space" data-id="${esc(space.id)}" data-root="${esc(root.id)}" data-chat="${esc(chat?.id)}">${icon(space.archived ? "Archive" : chat ? "MessageSquare" : "GitBranch")}<span><strong>${esc(label)}</strong><small>${esc(detail)}</small></span></button>`,
      );
    for (const [act, glyph, title] of [
      ["create", "Plus", "New workspace"],
      ["add-project", "FolderOpen", "Add project"],
      ["preferences", "Settings2", "Settings"],
      ["archive", "Archive", "Archived workspaces"],
    ])
      if (
        [title, t(title)].some((label) => label.toLocaleLowerCase().includes(q))
      )
        items.push(row(act, glyph, title));
    results.innerHTML =
      items.join("") || `<p class="hint">${t("No matches.")}</p>`;
  };
  input.oninput = fill;
  const form = d.querySelector("form");
  form.onsubmit = (e) => e.preventDefault();
  form.onkeydown = (e) =>
    listKeys(e, input, [...results.querySelectorAll("button")]);
  fill();
}
export function filesPrompt(root) {
  const label = L("Search workspace files…", "搜尋工作區檔案⋯");
  const d = modal(
    "Reference a file",
    `<input id="pick-file" type="search" aria-label="${label}" placeholder="${label}" autofocus><div id="pick-results"></div>`,
  );
  const input = d.querySelector("#pick-file"),
    results = d.querySelector("#pick-results");
  let seq = 0;
  async function loadFiles() {
    const n = ++seq;
    results.setAttribute("aria-busy", "true");
    results.textContent = L("Searching…", "搜尋中⋯");
    try {
      const result = await call("files", { root, query: input.value });
      if (n !== seq || !input.isConnected || !d.open) return;
      results.innerHTML =
        result.items
          .slice(0, 70)
          .map((p) => row("pick-path", "File", p, "", `data-path="${esc(p)}"`))
          .join("") || `<p class="hint">${t("No matches.")}</p>`;
    } catch (e) {
      if (n === seq) results.textContent = t(String(e));
    } finally {
      if (n === seq) results.removeAttribute("aria-busy");
    }
  }
  input.oninput = loadFiles;
  d.querySelector("form").onkeydown = (e) =>
    listKeys(e, input, [...results.querySelectorAll("button")]);
  loadFiles();
}
