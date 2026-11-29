import { esc, icon, providers } from "./common.js";
import { L, t } from "./locale.js";

export function shortcuts(sendKey) {
  const groups = [
    [
      t("Workspaces"),
      [
        [t("New workspace"), "⌘ N"],
        [t("Search"), "⌘ K"],
        [t("Home"), "⇧ ⌘ H"],
        [t("Go back"), "⌘ ["],
        [t("Go forward"), "⌘ ]"],
        [t("Run action"), "⌘ R"],
        [t("Edit file"), "⌘ E"],
      ],
    ],
    [
      L("Chat", "聊天"),
      [
        [t("New chat"), "⌘ T"],
        [t("Send message"), sendKey === "command" ? "⌘ ↵" : "↵"],
        [t("New line"), "⇧ ↵"],
      ],
    ],
    [
      t("Appearance"),
      [
        [t("Toggle sidebar"), "⌘ B"],
        [t("Toggle inspector"), "⌥ ⌘ B"],
        [t("Zoom in"), "⌘ +"],
        [t("Zoom out"), "⌘ −"],
        [t("Actual size"), "⌘ 0"],
      ],
    ],
    [
      t("Settings"),
      [
        [t("Settings"), "⌘ ,"],
        [t("Search settings"), "⌘ F"],
        [t("Keyboard shortcuts"), "⌘ /"],
      ],
    ],
  ];
  const find = L("Find a command or key…", "搜尋指令或按鍵⋯");
  return (
    `<label class="shortcut-search">${icon("Search")}<input id="shortcut-filter" type="search" aria-label="${find}" placeholder="${find}" autocomplete="off"></label>` +
    groups
      .map(
        ([name, rows]) =>
          `<section class="shortcut-group"><h2 class="pref-section">${name}</h2><div class="pref-list">${rows
            .map(
              ([label, keys]) =>
                `<div class="pref-row shortcut-row" data-keys="${esc(keys)}"><div class="pref-copy"><h3>${esc(label)}</h3></div><span class="keycaps">${keys
                  .split(" ")
                  .map((k) => `<kbd>${esc(k)}</kbd>`)
                  .join("")}</span></div>`,
            )
            .join("")}</div></section>`,
      )
      .join("") +
    `<p class="pref-note" role="status" id="shortcut-empty" hidden>${t("No matches.")}</p>`
  );
}

export function filterShortcuts(container, value) {
  const q = value.trim().toLocaleLowerCase();
  const keys = q
    .replace(/command|cmd/g, "⌘")
    .replace(/option|alt/g, "⌥")
    .replace(/shift/g, "⇧")
    .replace(/enter|return/g, "↵")
    .replace(/-/g, "−")
    .replace(/\s/g, "")
    .replace(/([⌘⌥⇧])\+(?=.)/g, "$1");
  let count = 0;
  for (const group of container.querySelectorAll(".shortcut-group")) {
    let matches = 0;
    for (const row of group.querySelectorAll(".shortcut-row")) {
      row.hidden =
        !row.querySelector("h3").textContent.toLocaleLowerCase().includes(q) &&
        !row.dataset.keys.replace(/\s/g, "").toLocaleLowerCase().includes(keys);
      if (!row.hidden) matches++;
    }
    group.hidden = matches === 0;
    count += matches;
  }
  container.querySelector("#shortcut-empty").hidden = count > 0;
}

export function usageSummary(usage) {
  if (!usage)
    return `<p class="pref-note" role="status">${L("Loading usage…", "正在讀取用量⋯")}</p>`;
  const { total, providers: rows } = usage;
  const locale = document.documentElement.lang;
  const count = (n) => (n == null ? "—" : n.toLocaleString(locale));
  const money = (n) =>
    n == null
      ? "—"
      : "US$" +
        n.toLocaleString(locale, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        });
  const tokens =
    total.input == null && total.output == null
      ? null
      : (total.input || 0) + (total.output || 0);
  const metrics = [
    [L("Reported turns", "已回報回合"), count(total.turns)],
    [L("Reported tokens", "已回報 token"), count(tokens)],
    [L("Reported cost", "已回報費用"), money(total.cost)],
  ];
  return (
    `<dl class="usage-totals">${metrics.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join("")}</dl>` +
    (rows.length
      ? `<h2 class="pref-section">${L("By agent", "各代理用量")}</h2><div class="usage-table"><table><thead><tr><th>${t("Agent")}</th><th>${L("Turns", "回合")}</th><th>${L("Input tokens", "輸入 token")}</th><th>${L("Output tokens", "輸出 token")}</th></tr></thead><tbody>${rows
          .map(
            (r) =>
              `<tr><th scope="row">${esc(providers[r.provider] || r.provider)}</th><td>${count(r.turns)}</td><td>${count(r.input)}</td><td>${count(r.output)}</td></tr>`,
          )
          .join(
            "",
          )}</tbody></table></div><p class="pref-note">${L("Totals cover usage reported on this Mac. A dash means the agent didn’t report a value.", "統計這台 Mac 上代理回報的用量。破折號表示代理未回報該數值。")}</p>`
      : `<p class="pref-note">${L("Usage appears here after an agent reports its first turn.", "代理回報第一個回合後，就能在這裡查看用量。")}</p>`)
  );
}
