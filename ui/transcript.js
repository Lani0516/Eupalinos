import { esc, icon, agentLogo, providers } from "./common.js";
import { L } from "./locale.js";

function userPrompt(body) {
  const file =
    "\\.context/attachments/[0-9a-f-]{36}/attachment\\.(?:png|jpg|gif|webp|txt)";
  const pattern = new RegExp(
    `\\[((?:\\\\.|[^\\]\\n])+)\\]\\(@(${file})\\)|@(${file})`,
    "gi",
  );
  let last = 0,
    output = "",
    images = 0,
    files = 0;
  for (const match of body.matchAll(pattern)) {
    const path = match[2] || match[3],
      image = !path.endsWith(".txt");
    const caption =
      match[1]?.replace(/\\([\\[\]])/g, "$1") ||
      (image
        ? L(`image #${++images}`, `圖片 #${images}`)
        : L(`file #${++files}`, `檔案 #${files}`));
    output += esc(body.slice(last, match.index));
    output += `<button type="button" class="message-attachment" data-action="preview-attachment" data-path="${esc(path)}" data-name="${esc(caption)}" title="${esc(path)}" aria-label="${esc(L("Preview ", "預覽 ") + caption)}">${icon(image ? "ImagePlus" : "FileText", 14)}<span>${esc(caption)}</span></button>`;
    last = match.index + match[0].length;
  }
  return output + esc(body.slice(last));
}

const glyph = {
  shell: "Terminal",
  read: "FileText",
  write: "FilePenLine",
  edit: "FileDiff",
  search: "Search",
  mcp: "Unplug",
  agent: "Bot",
  tool: "Wrench",
};

function elapsed(ms) {
  const tenths = Math.floor(Math.max(0, ms) / 100);
  const minutes = Math.floor(tenths / 600);
  const seconds = ((tenths % 600) / 10).toFixed(1);
  return minutes
    ? L(`${minutes}m, ${seconds}s`, `${minutes} 分 ${seconds} 秒`)
    : L(`${seconds}s`, `${seconds} 秒`);
}

const dots = [
  [3, 3],
  [8, 3],
  [13, 3],
  [13, 8],
  [13, 13],
  [8, 13],
  [3, 13],
  [3, 8],
]
  .map(
    ([x, y], index) =>
      `<circle cx="${x}" cy="${y}" r="1.35" style="--dot:${index}"/>`,
  )
  .join("");

export function runningClock(start) {
  const label = L("Running", "執行中");
  return `<div class="run-clock" role="timer" aria-live="off" aria-label="${label}" title="${label}"><svg class="run-spinner" style="--phase:${-((Date.now() - start) % 1200)}ms" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">${dots}</svg><time data-start="${start}">${elapsed(Date.now() - start)}</time></div>`;
}

let timer;
export function syncClock() {
  clearInterval(timer);
  const clock = document.querySelector("#view .run-clock time[data-start]");
  if (!clock || document.hidden) return;
  const start = Number(clock.dataset.start);
  const tick = () => {
    if (!clock.isConnected) return clearInterval(timer);
    clock.textContent = elapsed(Date.now() - start);
  };
  tick();
  timer = setInterval(tick, 100);
}
document.addEventListener("visibilitychange", syncClock);

function finishedClock(user) {
  if (user?.ended_ms == null) return "";
  const stopped = user.outcome === "stopped",
    failed = user.outcome === "failed";
  const label = stopped
    ? L("Stopped", "已停止")
    : failed
      ? L("Failed", "執行失敗")
      : L("Elapsed time", "執行時間");
  return `<span class="run-duration" title="${label}" aria-label="${label} ${elapsed(user.ended_ms - user.started_ms)}">${icon(stopped ? "Square" : failed ? "CircleAlert" : "Clock3", 13)}${stopped || failed ? label + " " : ""}<time>${elapsed(user.ended_ms - user.started_ms)}</time></span>`;
}

function toolKind(row) {
  if (row.kind) return row.kind;
  // Older releases stored only a command or a tool name.
  if (/\s/.test(row.body)) return "shell";
  if (row.body.includes(".")) return "mcp";
  return "tool";
}

function toolRow(row, live, compact) {
  const kind = toolKind(row);
  const legacyCommand = !row.kind && kind === "shell";
  const label = legacyCommand ? "Shell" : row.body;
  const detail = legacyCommand ? row.body : row.detail;
  const file = ["read", "edit", "write"].includes(kind) && detail;
  const suffix = file && detail.match(/\.([a-z0-9]{1,5})$/i)?.[1];
  const visibleDetail =
    compact && file && !detail.includes(", ")
      ? detail.split("/").pop() || detail
      : detail;
  const lines =
    row.line_count == null
      ? ""
      : L(
          ` ${row.line_count} ${row.line_count === 1 ? "line" : "lines"}`,
          ` ${row.line_count} 行`,
        );
  const current = live && row.state === "running";
  const state = current
    ? L("Running", "執行中")
    : row.state === "failed"
      ? L("Failed", "工具失敗")
      : "";
  return `<div class="activity-tool${current ? " current" : ""}${row.state === "failed" ? " failed" : ""}"><span class="tool-glyph" title="${esc(state || label)}">${icon(glyph[kind] || glyph.tool, 15)}</span><span class="tool-name" title="${esc(label)}">${esc(label)}${lines}</span>${detail ? `<code class="tool-detail${file ? " file-detail" : ""}" title="${esc(detail)}">${suffix ? `<span class="file-extension" aria-hidden="true">${esc(suffix.toUpperCase())}</span>` : ""}<span>${esc(visibleDetail)}</span></code>` : ""}${state ? `<span class="tool-state">${state}</span>` : ""}</div>`;
}

function summaryText(tools, notes) {
  const counts = [];
  if (tools)
    counts.push(
      L(
        `${tools} tool ${tools === 1 ? "call" : "calls"}`,
        `${tools} 次工具呼叫`,
      ),
    );
  if (notes)
    counts.push(
      L(`${notes} ${notes === 1 ? "message" : "messages"}`, `${notes} 則訊息`),
    );
  return counts.join(L(", ", "，"));
}

function activity(user, rows, live, options) {
  const duration = finishedClock(user);
  const clock = live ? runningClock(user.started_ms) : "";
  if (!rows.length)
    return (
      clock || (duration && `<div class="run-time-only">${duration}</div>`)
    );
  const tools = rows.filter((r) => r.role === "tool");
  const notes = rows.filter((r) => r.role !== "tool");
  const kinds = [...new Set(tools.map(toolKind))];
  const marks = kinds
    .slice(-4)
    .map((kind) => icon(glyph[kind] || glyph.tool, 13))
    .join("");
  const key = String(user?.seq ?? rows[0].seq);
  const open = options.open.get(key) ?? options.expand;
  const rowHtml = (r, compact) =>
    r.role === "tool"
      ? toolRow(r, live, compact)
      : `<div class="activity-note">${options.markdown(r.body)}</div>`;
  let preview = "";
  if (live) {
    const current = tools.filter((r) => r.state === "running");
    const lastTool = tools.at(-1);
    const latest = [
      notes.at(-1),
      ...(current.length ? current : lastTool ? [lastTool] : []),
    ]
      .filter(Boolean)
      .sort((a, b) => a.seq - b.seq);
    preview = `<div class="activity-rail activity-preview">${latest.map((r) => rowHtml(r, true)).join("")}</div>`;
  }
  return `<section class="message tool run-activity"><details class="activity-history" data-turn="${key}" data-default-open="${options.expand}" ${open ? "open" : ""}><summary>${icon(tools.length ? "Wrench" : "MessageSquare", 15)}<span>${summaryText(tools.length, notes.length)}</span><span class="activity-glyphs" aria-hidden="true">${marks}</span>${duration}<span class="activity-chevron">${icon("ChevronRight", 13)}</span></summary><div class="activity-rail activity-log">${rows.map((r) => rowHtml(r, false)).join("")}</div></details>${preview}${clock}</section>`;
}

function renderTurn(user, messages, active, options) {
  const live = active && user?.started_ms != null && user.ended_ms == null;
  const last = messages.findLast((m) =>
    ["tool", "assistant", "commentary"].includes(m.role),
  );
  const reply =
    user?.started_ms != null
      ? user.reply_seq
      : last?.role === "assistant"
        ? last.seq
        : null;
  const work = messages.filter(
    (m) =>
      m.seq !== reply && ["tool", "assistant", "commentary"].includes(m.role),
  );
  const output = messages.filter(
    (m) =>
      m.seq === reply || !["tool", "assistant", "commentary"].includes(m.role),
  );
  return (
    (user ? `<div class="message user">${userPrompt(user.body)}</div>` : "") +
    activity(user, work, live, options) +
    output
      .map(
        (m) =>
          `<div class="message ${esc(m.role)}">${m.role === "assistant" ? options.author + options.markdown(m.body) : esc(m.body)}</div>`,
      )
      .join("")
  );
}

const viewPane = document.querySelector("#view");
const latest = document.querySelector("#latest-message");
let observedThread;
function updateLatest() {
  latest.hidden = !observedThread?.isConnected || -viewPane.scrollTop < 65;
}
const threadSize = new ResizeObserver(() => {
  if (observedThread && !observedThread.isConnected) {
    threadSize.unobserve(observedThread);
    observedThread = null;
  }
  updateLatest();
});
threadSize.observe(viewPane);
viewPane.addEventListener("scroll", updateLatest, { passive: true });
latest.onclick = () => {
  viewPane.scrollTop = 0;
  (document.querySelector("#prompt") || viewPane).focus({
    preventScroll: true,
  });
  updateLatest();
};

export function renderThread(
  view,
  entries,
  { chat, provider, active, expand, older, markdown, follow },
) {
  // The single article stays chronological. Its scroll container measures offsets
  // from the bottom, so a growing composer leaves a reader at the latest reply.
  const sameChat =
    observedThread?.isConnected && observedThread.dataset.chat === chat;
  const previousTop = view.scrollTop,
    previousHeight = view.scrollHeight;
  const open = new Map();
  for (const details of view.querySelectorAll(".activity-history")) {
    if (details.dataset.defaultOpen === String(expand))
      open.set(details.dataset.turn, details.open);
  }
  const focused = document.activeElement?.closest(".activity-history > summary")
    ?.parentElement.dataset.turn;
  const author = `<div class="reply-author">${agentLogo(provider)}${esc(providers[provider] || provider)}</div>`;
  const options = { expand, open, markdown, author };
  const blocks = [];
  let user = null,
    messages = [];
  for (const m of entries) {
    if (m.role === "user") {
      if (user || messages.length)
        blocks.push(renderTurn(user, messages, false, options));
      user = m;
      messages = [];
    } else messages.push(m);
  }
  blocks.push(renderTurn(user, messages, active, options));
  if (observedThread) threadSize.unobserve(observedThread);
  view.innerHTML = `<article class="thread" data-chat="${esc(chat)}">${older ? `<button class="compact" data-action="older">${L("Earlier messages", "較早的訊息")}</button>` : ""}${blocks.join("")}</article>`;
  observedThread = view.firstElementChild;
  threadSize.observe(observedThread);
  if (!sameChat || (follow && -previousTop < 65)) view.scrollTop = 0;
  else if (follow)
    view.scrollTop = previousTop - (view.scrollHeight - previousHeight);
  else view.scrollTop = previousTop; // Prepending older turns keeps their successors in place.
  updateLatest();
  latest.innerHTML = icon("ArrowDown", 14) + L("Latest message", "最新訊息");
  if (focused)
    view
      .querySelector(`[data-turn="${focused}"] > summary`)
      ?.focus({ preventScroll: true });
  syncClock();
}
