import { esc, icon } from "./common.js";
import { L, t } from "./locale.js";

const number = (value) =>
  new Intl.NumberFormat("en", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(value);
const finite = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0;
export function quotaWindow(minutes) {
  if (!finite(minutes) || minutes <= 0) return "";
  return minutes % 1440 === 0
    ? minutes / 1440 + "d"
    : minutes % 60 === 0
      ? minutes / 60 + "h"
      : minutes + "m";
}
function meter(value, label) {
  const percent = Math.max(0, Math.min(100, value)),
    filled = Math.round(percent * 0.6);
  return `<span class="dot-meter" role="meter" aria-label="${esc(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percent)}" data-level="${percent >= 90 ? "high" : "normal"}">${Array.from({ length: 60 }, (_, i) => `<i${i < filled ? ' class="filled"' : ""}></i>`).join("")}</span>`;
}
function group(name, body, hint, action = "usage-page", key = "") {
  return `<button type="button" class="usage-group" data-metric="${key}" data-action="${action}" title="${esc(hint)}" aria-label="${esc(hint)}"><span class="usage-label">${name}</span><span class="usage-value">${body}</span></button>`;
}
export function usageStrip(data) {
  const total = data?.total || {},
    last = data?.last || {},
    groups = [];
  if (
    finite(last.context_used) &&
    finite(last.context_max) &&
    last.context_max > 0
  ) {
    const ratio = Math.min(100, (100 * last.context_used) / last.context_max);
    const label = L("Context", "上下文");
    const value = `${number(last.context_used)} / ${number(last.context_max)}`;
    groups.push(
      group(
        label,
        `${meter(ratio, label)}<span class="context-count">${value}</span><b>${Math.round(ratio)}%</b>`,
        L("Context used: ", "已使用上下文：") +
          value +
          ` (${Math.round(ratio)}%)`,
        "usage-page",
        "context",
      ),
    );
  }
  if (finite(total.input) || finite(total.output) || finite(total.cost)) {
    const tokens = (total.input || 0) + (total.output || 0);
    const counts = [
      finite(total.input)
        ? L("Input ", "輸入 ") + total.input.toLocaleString()
        : "",
      finite(total.output)
        ? L("Output ", "輸出 ") + total.output.toLocaleString()
        : "",
      finite(total.cost) ? "US$" + total.cost.toFixed(2) : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const body =
      (finite(total.input) || finite(total.output)
        ? `${icon("Activity", 14)}<b>${number(tokens)}</b><span>tokens</span>`
        : "") +
      (finite(total.cost)
        ? `<span class="usage-cost">US$${total.cost.toFixed(2)}</span>`
        : "");
    groups.push(group(t("Usage"), body, counts, "usage-page", "tokens"));
  }
  if (finite(last.limit_used)) {
    const label = L("Limits", "額度"),
      window = quotaWindow(last.window_minutes);
    groups.push(
      group(
        label,
        `${window ? `<span>${window}</span>` : ""}${meter(last.limit_used, label)}<b>${Math.round(last.limit_used)}%</b>`,
        L("Account quota used", "帳號額度已使用") +
          ` ${Math.round(last.limit_used)}%` +
          (window ? ` · ${window}` : ""),
        "usage-page",
        "limit",
      ),
    );
  }
  if (last.auth)
    groups.push(
      group(
        L("Auth", "認證"),
        `${icon("KeyRound", 13)}<span class="auth-name">${esc(last.auth)}</span>${icon("ChevronRight", 12)}`,
        L("Authentication: ", "認證方式：") + last.auth,
        "agent-options",
        "auth",
      ),
    );
  return groups.join("");
}
