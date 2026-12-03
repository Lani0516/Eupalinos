import { $, esc, icon, button, call, toast } from "./common.js";
import { optionsFor, paintModelChoice } from "./model-choice.js";
import { L, t } from "./locale.js";
import {
  bindAttachmentInput,
  createAttachments,
  paintAttachments,
} from "./attachments.js";
import { mountPromptEditor, promptMarkup } from "./prompt-editor.js";
import { usageStrip } from "./usage-strip.js";
export { promptText } from "./prompt-editor.js";
const totals = new Map(),
  controllers = new Map(),
  outbox = new Map();
const files = (chat) => {
  try {
    return JSON.parse(localStorage.getItem("clips." + chat) || "[]");
  } catch {
    return [];
  }
};
const setFiles = (chat, v) =>
  localStorage.setItem(
    "clips." + chat,
    JSON.stringify(v.map(({ bytes, ...clip }) => clip)),
  );
export function parts(chat) {
  return [...(controllers.get(chat)?.clips || files(chat))];
}
export function clearParts(chat, sent) {
  const controller = controllers.get(chat);
  if (controller) controller.clear(sent);
  else
    setFiles(
      chat,
      files(chat).filter((c) => !sent.some((p) => p.path === c.path)),
    );
}
export function restoreParts(chat, sent) {
  const controller = controllers.get(chat);
  if (controller) controller.restore(sent);
  else setFiles(chat, [...sent, ...files(chat)]);
}
export function removePart(chat, path) {
  const controller = controllers.get(chat);
  const clip = parts(chat).find((c) => c.path === path);
  if (controller && clip) controller.remove(clip);
  else
    setFiles(
      chat,
      files(chat).filter((c) => c.path !== path),
    );
}
export function busyFiles(chat) {
  return !!controllers.get(chat)?.pending;
}
export function seedParts(chat, root, clips) {
  const controller = createAttachments({
    initial: clips,
    root: () => root,
    editor: () => null,
    changed: (files) => setFiles(chat, files),
  });
  controllers.set(chat, controller);
  setFiles(chat, clips);
}
export async function prepareParts(chat, root) {
  await controllers.get(chat)?.store(root);
  return parts(chat);
}
const armed = new Set();
function pending(chat) {
  if (!outbox.has(chat)) {
    try {
      outbox.set(
        chat,
        JSON.parse(localStorage.getItem("queue." + chat) || "[]"),
      );
    } catch {
      outbox.set(chat, []);
    }
  }
  return outbox.get(chat);
}
function saveQueue(chat) {
  localStorage.setItem("queue." + chat, JSON.stringify(pending(chat)));
}
export function enqueue(chat, job) {
  pending(chat).push(job);
  armed.add(chat);
  saveQueue(chat);
}
export function resumeQueue(chat) {
  armed.add(chat);
}
export function takeNext(chat, provider) {
  if (!armed.has(chat)) return;
  const next = pending(chat).shift();
  // Older queues copied the global Codex effort into Claude jobs, where it was ignored.
  if (next && provider === "claude" && !Object.hasOwn(next, "speed")) {
    next.effort = "";
    next.speed = "standard";
  }
  saveQueue(chat);
  return next;
}
export function queueCount(chat) {
  return pending(chat).length;
}
export function discardQueue(chat) {
  outbox.delete(chat);
  armed.delete(chat);
  localStorage.removeItem("queue." + chat);
}
export async function queryUsage(chat) {
  if (!chat) return;
  const data = await call("usage", { chat });
  totals.set(chat, data);
  const slot = $("#chat-status");
  if (slot?.dataset.chat === chat) {
    paintStatus(slot);
    updateRing(slot.parentElement, data);
  }
}
const accounts = new Map();
function paintStatus(slot) {
  const entry = accounts.get(slot.dataset.account);
  // While the current account is being identified, keep old chat quotas out of its slot.
  const account =
    entry?.value ?? (entry?.expires === Infinity ? { windows: [] } : null);
  const html =
    usageStrip(totals.get(slot.dataset.chat), slot.dataset.provider, account) ||
    (slot.dataset.empty
      ? `<span class="usage-pending">${esc(slot.dataset.empty)}</span>`
      : "");
  if (slot.usageMarkup === html) return;
  const focus =
    slot.contains(document.activeElement) &&
    document.activeElement.dataset.action;
  slot.innerHTML = html;
  slot.usageMarkup = html;
  if (focus) {
    const next =
      slot.querySelector(`[data-action="${focus}"]`) ??
      slot.parentElement.querySelector('[data-action="toggle-usage"]');
    next?.focus({ preventScroll: true });
  }
}
function refreshAccount(slot) {
  if (
    !slot ||
    slot.hidden ||
    !["codex", "claude"].includes(slot.dataset.provider)
  )
    return;
  const key = slot.dataset.account;
  const now = Date.now();
  const cached = accounts.get(key);
  if (cached && cached.expires > now) return;
  for (const [scope, entry] of accounts) {
    if (entry.expires <= now) accounts.delete(scope);
  }
  const entry = { value: cached?.value, expires: Infinity };
  accounts.set(key, entry);
  call("account_usage", { chat: slot.dataset.chat })
    .then((value) => {
      entry.value = value;
    })
    .catch(() => {
      entry.value = null;
    })
    .finally(() => {
      entry.expires = Date.now() + 60000;
      const active = $("#chat-status");
      if (active?.dataset.account === key) paintStatus(active);
    });
}
window.addEventListener("focus", () => refreshAccount($("#chat-status")));
function updateRing(element, data) {
  const last = data?.last;
  const ratio =
    last?.context_max > 0 && Number.isFinite(last.context_used)
      ? Math.min(1, Math.max(0, last.context_used / last.context_max))
      : 0;
  element.style.setProperty("--context-fill", ratio * 100 + "%");
}
export async function addFile(s, file) {
  return controllers.get(s.chat?.id)?.add([file]);
}
export function pickFiles(chat) {
  controllers.get(chat)?.pick();
}
export function drawComposer(s, act, refresh, provider) {
  const el = $("#composer"),
    chat = s.chat?.id;
  if (
    !chat ||
    s.root?.kind === "ssh" ||
    s.screen !== "chat" ||
    s.space?.archived
  ) {
    el.replaceChildren();
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const running = s.active.includes(chat),
    queued = queueCount(chat);
  const choice = {
    provider: s.chat.provider,
    ...optionsFor(s.settings, s.chat.provider, s.chat),
  };
  const usageOpen = s.settings.usage_strip !== "off";
  const usageLabel = usageOpen
    ? L("Hide context usage", "隱藏上下文用量")
    : L("Show context usage", "顯示上下文用量");
  const placeholder = running
    ? L("Add a follow up", "追加訊息⋯")
    : L("Message " + provider + "…", "傳訊息給 " + provider + "⋯");
  let p = el.querySelector("#prompt");
  const draft = localStorage.getItem("draft." + chat) || "";
  if (!p || el.dataset.chat !== chat || !controllers.has(chat)) {
    el.dataset.chat = chat;
    el.innerHTML = `<div class="status-strip" id="chat-status" data-chat="${chat}"></div><div class="composer-box">${promptMarkup({ id: "prompt", placeholder, label: t("Message") })}<div class="attachments"></div><div class="queue-status" hidden></div><div class="compose-foot"></div></div>`;
    p = el.querySelector("#prompt");
    const root = s.root.id;
    const controller =
      controllers.get(chat) || createAttachments({ initial: files(chat) });
    controller.connect({
      root: () => root,
      editor: () => p.editor,
      changed: (clips) => setFiles(chat, clips),
      refresh() {
        if (p.isConnected && s.chat?.id === chat) {
          paintAttachments(el.querySelector(".attachments"), controller);
          p.editor?.update(controller.clips);
          p.ready?.();
        }
      },
    });
    controllers.set(chat, controller);
    mountPromptEditor(p, {
      value: draft,
      clips: controller.clips,
      change(value, active) {
        localStorage.setItem("draft." + chat, value);
        controller.reconcile(active);
        p.ready?.();
      },
      preview: (clip) => controller.preview(clip),
    });
    bindAttachmentInput(
      p,
      el.querySelector(".composer-box"),
      controller,
      () => s.settings.long_paste !== "off",
    );
  } else if (p.value !== draft && !p.editor.composing) {
    p.value = draft;
  }
  const controller = controllers.get(chat),
    box = el.querySelector(".composer-box");
  p.dataset.placeholder = placeholder;
  if (p.value.trim() === s.namingPrompts.get(chat)?.prompt) p.value = "";
  const slot = el.querySelector("#chat-status");
  slot.hidden = !usageOpen;
  slot.dataset.provider = s.chat.provider;
  slot.dataset.account = JSON.stringify([
    s.root.id,
    s.chat.provider,
    s.settings[s.chat.provider],
    s.settings.env_file,
    s.repoPrefs?.find((p) => p.repo === s.root.repo && p.key === "env_file")
      ?.value,
  ]);
  slot.dataset.empty =
    s.settings.usage_strip === "on"
      ? L("Waiting for CLI usage…", "等待 CLI 回報用量⋯")
      : "";
  refreshAccount(slot);
  paintStatus(slot);
  updateRing(el, totals.get(chat));
  const queue = el.querySelector(".queue-status");
  queue.hidden = !queued;
  queue.innerHTML = queued
    ? `${icon("ListEnd", 14)}<span>${L(queued + " queued", queued + " 則待送訊息")}</span>${!running ? '<button data-action="resume-queue">' + L("Resume", "繼續傳送") + "</button>" : ""}<button data-action="clear-queue">${t("Cancel")}</button>`
    : "";
  const sendKey = s.settings.send_key === "command" ? "⌘ ↵" : "↵";
  const modeHint = s.plan
    ? L("Switch to Code mode", "切換到程式模式")
    : L("Switch to Plan mode", "切換到規劃模式");
  const sendHint = running
    ? L("Append after this turn", "在目前回合後追加")
    : t("Send");
  const foot = box.querySelector(".compose-foot");
  foot.innerHTML = `
    <button type="button" class="text-button model-control" data-action="agent-options" aria-haspopup="dialog" aria-expanded="false"></button>
    <span class="spacer"></span>
    <button type="button" class="icon-button" data-action="plan" aria-pressed="${s.plan}" aria-label="${L("Plan mode", "規劃模式")}" title="${modeHint}">${icon(s.plan ? "BookOpen" : "Blocks", 16)}</button>
    <button type="button" class="icon-button" data-action="toggle-usage" aria-controls="chat-status" aria-expanded="${usageOpen}" title="${usageLabel}" aria-label="${usageLabel}"><i class="context-ring" aria-hidden="true"></i></button>
    ${button("attach-menu", "Plus", t("Add attachment"), 'aria-haspopup="menu" aria-expanded="false"')}
    ${running ? `<button class="icon-button stop-turn" type="button" data-action="stop" title="${t("Stop")}" aria-label="${t("Stop")}">${icon("Square", 12)}</button>` : ""}
    <button type="button" class="send" data-action="send" ${running ? 'data-queue="1"' : ""} aria-label="${running ? L("Append message", "追加訊息") : t("Send message")}" title="${sendHint} (${sendKey})">${icon("ArrowUp", 16)}</button>`;
  paintModelChoice(foot.querySelector(".model-control"), choice);
  const sendButton = box.querySelector('[data-action="send"]');
  p.ready = () => {
    const clips = controller.clips;
    sendButton.disabled =
      controller.pending || (!p.value.trim() && !clips.length);
    sendButton.hidden = running && !p.value.trim() && !clips.length;
  };
  p.ready();
  paintAttachments(el.querySelector(".attachments"), controller);
  p.onfocus = () => {
    box.dataset.editing = "true";
  };
  p.onblur = () => {
    delete box.dataset.editing;
  };
  p.onkeydown = (e) => {
    if (
      e.key !== "Enter" ||
      e.shiftKey ||
      e.altKey ||
      e.isComposing ||
      p.editor.composing ||
      e.keyCode === 229
    )
      return;
    if (s.settings.send_key === "command" && !e.metaKey && !e.ctrlKey) return;
    e.preventDefault();
    if (e.repeat || sendButton.disabled) return;
    act(
      "send",
      e.metaKey && running && s.settings.send_key !== "command"
        ? { dataset: { queue: "1" } }
        : undefined,
    ).catch(toast);
  };
}
