import { agentLogo, esc, icon } from "./common.js";
import { L } from "./locale.js";

const compact = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const exact = new Intl.NumberFormat("en");
const finite = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0;
const count = (n) => compact.format(n).replace(/K$/, "k");

export function quotaWindow(minutes) {
  if (!finite(minutes) || minutes <= 0) return "";
  if (minutes % 1440 === 0) return minutes / 1440 + L("d", " 天");
  if (minutes % 60 === 0) return minutes / 60 + L("h", " 小時");
  return minutes + L("m", " 分鐘");
}

function meter(percent) {
  return `<i aria-hidden="true" class="usage-meter${percent >= 90 ? " usage-high" : ""}" style="--fill:${Math.min(100, percent)}%"></i>`;
}

function percent(value) {
  return `<b${value >= 90 ? ' class="usage-high"' : ""}>${Math.round(value)}%</b>`;
}
function cell(key, label, value, detail) {
  return `<span class="usage-cell" data-metric="${key}" title="${esc(detail)}"><span class="usage-label">${label}</span><span class="usage-value">${value}</span></span>`;
}

export function usageStrip(data, provider, account) {
  const total = data?.total || {},
    last = data?.last || {};
  const cells = [],
    details = [];
  function add(key, label, value, detail) {
    cells.push(cell(key, label, value, detail));
    details.push(detail);
  }
  if (
    finite(last.context_used) &&
    finite(last.context_max) &&
    last.context_max > 0
  ) {
    const ratio = Math.min(100, (100 * last.context_used) / last.context_max);
    const counts = `${exact.format(last.context_used)} / ${exact.format(last.context_max)} tokens`;
    add(
      "context",
      L("Context", "上下文"),
      `${meter(ratio)}<span class="context-count">${count(last.context_used)} / ${count(last.context_max)}</span>${percent(ratio)}`,
      L("Context used ", "上下文已用 ") + counts + ` (${Math.round(ratio)}%)`,
    );
  }
  const hasInput = finite(total.input),
    hasOutput = finite(total.output);
  const cost = finite(total.cost) ? "$" + total.cost.toFixed(2) : "";
  if (hasInput || hasOutput || cost) {
    const tokens =
      (hasInput ? total.input : 0) + (hasOutput ? total.output : 0);
    const detail = [
      L("This chat", "本對話累計"),
      hasInput && L("Input ", "輸入 ") + exact.format(total.input),
      hasOutput && L("Output ", "輸出 ") + exact.format(total.output),
      cost && "US" + cost,
    ]
      .filter(Boolean)
      .join(" · ");
    add(
      "tokens",
      L("Usage", "用量"),
      (hasInput || hasOutput
        ? `<span class="usage-tokens">${icon("Coins", 13)}${count(tokens)}</span>`
        : "") + (cost ? `<b>${cost}</b>` : ""),
      detail,
    );
  }

  // Only fall back to the chat's historical telemetry when no account could be identified.
  const windows = account
    ? account.windows || []
    : finite(last.limit_used)
      ? [{ minutes: last.window_minutes, used: last.limit_used }]
      : [];
  if (windows.length) {
    const usageDetail = windows
      .map(({ minutes, used }) =>
        [
          quotaWindow(minutes),
          L("quota used ", "額度已用 ") + Math.round(used) + "%",
        ]
          .filter(Boolean)
          .join(" "),
      )
      .join(" · ");
    const gauges = windows
      .map(({ minutes, used }) => {
        const period = quotaWindow(minutes);
        return `<span class="usage-window" data-window="${Number(minutes) || 0}">${period ? `<span>${period}</span>` : ""}${meter(used)}${percent(used)}</span>`;
      })
      .join("");
    const detail = account
      ? usageDetail
      : L("Last reported by this chat", "本對話最近回報") + " · " + usageDetail;
    add("limit", L("Limits", "額度"), gauges, detail);
  }
  const hint = [L("View usage details", "查看用量明細"), ...details].join("\n");
  const summary = cells.length
    ? `<button type="button" class="usage-summary" data-action="usage-page" title="${esc(hint)}" aria-label="${esc(hint)}">${cells.join("")}</button>`
    : "";
  const auth = account ? account.auth : last.auth === "none" ? null : last.auth;
  const name = account?.plan || auth;
  if (!name) return summary;
  const manage =
    (provider === "codex" && auth === "ChatGPT") ||
    (provider === "claude" && auth === "Claude");
  const accountName = [auth, account?.plan].filter(Boolean).join(" · ");
  const label = L("Manage usage", "管理用量");
  const logo =
    provider === "codex"
      ? '<img class="agent-logo" src="./brands/codex.svg#mark" width="15" height="15" alt="">'
      : agentLogo(provider);
  const planButton = `<button type="button" class="usage-plan" data-action="agent-options" aria-haspopup="dialog" title="${esc(accountName || name)}" aria-label="${L("Model options", "模型選項")} · ${esc(accountName || name)}">${logo}<span>${esc(name)}</span></button>`;
  const link = manage
    ? `<button type="button" class="usage-manage" data-action="manage-usage" data-provider="${provider}" title="${label} · ${esc(auth)}" aria-label="${label} · ${esc(auth)}"><span>${label}</span>${icon("ArrowUpRight", 13)}</button>`
    : "";
  return (
    summary +
    `<span class="usage-cell usage-account" data-metric="auth"><span class="usage-label">${L("Auth", "帳號")}</span><span class="usage-value">${planButton}${link}</span></span>`
  );
}
