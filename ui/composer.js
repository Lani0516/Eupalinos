import { $, esc, icon, button, call, toast } from "./common.js";
import { modelCaption, optionsFor } from "./model-choice.js";
import { L, t } from "./locale.js";
const totals = new Map(),
  influx = new Map(),
  outbox = new Map();
const files = (chat) => {
  try {
    return JSON.parse(localStorage.getItem("clips." + chat) || "[]");
  } catch {
    return [];
  }
};
const setFiles = (chat, v) =>
  localStorage.setItem("clips." + chat, JSON.stringify(v));
const number = (v) =>
  v == null
    ? "—"
    : new Intl.NumberFormat("en", {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(v);
export function parts(chat) {
  return files(chat);
}
export function clearParts(chat, sent) {
  setFiles(
    chat,
    files(chat).filter((c) => !sent.some((p) => p.path === c.path)),
  );
}
export function removePart(chat, path) {
  setFiles(
    chat,
    files(chat).filter((c) => c.path !== path),
  );
}
export function busyFiles(chat) {
  return !!influx.get(chat);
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
    slot.innerHTML = strip(chat) || esc(slot.dataset.empty);
    const ratio =
      data.last?.context_max > 0
        ? Math.min(
            1,
            Math.max(0, data.last.context_used / data.last.context_max),
          )
        : 0;
    slot.parentElement.style.setProperty("--context-fill", ratio * 100 + "%");
  }
}
function strip(chat) {
  const data = totals.get(chat);
  const u = data?.total || {},
    last = data?.last || {};
  const fields = [];
  if (last.context_used != null && last.context_max > 0)
    fields.push([
      L("Context", "上下文"),
      number(last.context_used) +
        " / " +
        number(last.context_max) +
        " · " +
        Math.round((100 * last.context_used) / last.context_max) +
        "%",
      number(last.context_used) + " / " + number(last.context_max),
    ]);
  if (u.input != null || u.output != null || u.cost != null) {
    const usage = [];
    if (u.input != null || u.output != null)
      usage.push(
        L("Tokens", "Token") + " " + number((u.input || 0) + (u.output || 0)),
      );
    if (u.cost != null) usage.push("US$" + Number(u.cost).toFixed(2));
    fields.push([
      t("Usage"),
      usage.join(" · "),
      L("Reported usage for this chat", "此聊天已回報的用量"),
    ]);
  }
  if (last.limit_used != null)
    fields.push([
      L("Limits", "額度"),
      Math.round(last.limit_used) + "%",
      L("Reported account quota used", "已回報的帳號額度使用率"),
    ]);
  if (last.auth)
    fields.push([
      L("Auth", "認證"),
      last.auth,
      L("Authentication reported by the CLI", "CLI 回報的認證方式"),
      "agent-options",
    ]);
  return fields
    .map(
      ([label, value, hint, action]) =>
        `<button data-action="${action || "usage-page"}" title="${esc(hint)}"><small>${label}</small><b>${esc(value)}</b></button>`,
    )
    .join("");
}
function thumbnail(file) {
  if (!file.type.startsWith("image/")) return Promise.resolve("");
  return new Promise((resolve) => {
    const i = new Image(),
      url = URL.createObjectURL(file);
    i.onload = () => {
      try {
        const scale = Math.min(1, 160 / i.width, 100 / i.height);
        const c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(i.width * scale));
        c.height = Math.max(1, Math.round(i.height * scale));
        c.getContext("2d").drawImage(i, 0, 0, c.width, c.height);
        resolve(c.toDataURL("image/jpeg", 0.7));
      } catch {
        resolve("");
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    i.onerror = () => {
      URL.revokeObjectURL(url);
      resolve("");
    };
    i.src = url;
  });
}
export async function addFile(s, file, refresh) {
  if (!s.chat || !s.root) return;
  const chat = s.chat.id,
    root = s.root.id;
  if (file.size > 8 * 1024 * 1024)
    throw Error(L("Attachments can be up to 8 MiB.", "附件上限為 8 MiB。"));
  if (files(chat).length + (influx.get(chat) || 0) >= 8)
    throw Error(
      L(
        "Attach up to eight files per message.",
        "每則訊息最多可附加八個檔案。",
      ),
    );
  influx.set(chat, (influx.get(chat) || 0) + 1);
  const sendButton = $("#composer .send");
  if (sendButton) sendButton.disabled = true;
  try {
    const [data, thumb] = await Promise.all([
      new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(",")[1]);
        r.onerror = () => reject(r.error);
        r.readAsDataURL(file);
      }),
      thumbnail(file),
    ]);
    const res = await call("attachment", {
      root,
      bytes: data,
      kind: file.type.startsWith("image/") ? "image" : "text",
    });
    setFiles(chat, [
      ...files(chat),
      { ...res, name: file.name || L("Pasted image", "貼上的圖片"), thumb },
    ]);
  } finally {
    influx.set(chat, influx.get(chat) - 1);
    if (s.chat?.id === chat) {
      refresh();
      $("#prompt")?.focus();
    }
  }
}
const visibleClips = 3;
function attachmentList(chat, clips, expanded) {
  if (!clips.length) return "";
  const chips = clips
    .map(
      (c) =>
        `<span class="chip" role="listitem">${c.thumb ? `<img alt="" src="${esc(c.thumb)}">` : icon("File", 14)}<span class="chip-name" title="${esc(c.name)}">${esc(c.name)}</span>${button("remove-clip", "X", L("Remove ", "移除附件 ") + c.name, `data-path="${esc(c.path)}"`)}</span>`,
    )
    .join("");
  return `<div class="attachments" data-chat="${esc(chat)}"><div class="chips" id="draft-attachments" role="list" aria-label="${L("Attachments", "附件")}">${chips}</div>${clips.length > visibleClips ? `<button type="button" class="more-attachments" aria-controls="draft-attachments" aria-expanded="${expanded}"></button>` : ""}</div>`;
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
    el.innerHTML = "";
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const running = s.active.includes(chat),
    clips = files(chat),
    queued = queueCount(chat),
    choice = {
      provider: s.chat.provider,
      ...optionsFor(s.settings, s.chat.provider, s.chat),
    };
  const attachments = el.querySelector(".attachments");
  const expanded =
    attachments?.dataset.chat === chat &&
    attachments
      .querySelector(".more-attachments")
      ?.getAttribute("aria-expanded") === "true";
  const sendKey = s.settings.send_key === "command" ? "⌘ ↵" : "↵";
  const usageOpen = s.settings.usage_strip !== "off";
  const usageLabel = usageOpen
    ? L("Hide context usage", "隱藏上下文用量")
    : L("Show context usage", "顯示上下文用量");
  const noUsage =
    s.settings.usage_strip === "on"
      ? L("Waiting for CLI usage…", "等待 CLI 回報用量⋯")
      : "";
  el.innerHTML = `<div class="status-strip" id="chat-status" data-chat="${chat}" data-empty="${esc(noUsage)}" ${usageOpen ? "" : "hidden"}>${strip(chat) || esc(noUsage)}</div><div class="composer-box" data-ultra="${choice.effort === "ultra"}"><textarea id="prompt" aria-label="${t("Message")}" placeholder="${running ? L("Add a follow up", "追加訊息⋯") : L("Message " + provider + "…", "傳訊息給 " + provider + "⋯")}"></textarea>
 ${attachmentList(chat, clips, expanded)}
 ${queued ? `<div class="queue-status">${L(queued + " queued", queued + " 則待送訊息")} ${!running ? '<button data-action="resume-queue">' + L("Resume", "繼續傳送") + "</button>" : ""} · <button data-action="clear-queue">${t("Cancel")}</button></div>` : ""}
 <div class="compose-foot"><button class="text-button model-control" data-action="agent-options" aria-haspopup="dialog" aria-expanded="false" aria-label="${L("Model options", "模型選項")}">${modelCaption(choice)}</button><button class="text-button" data-action="plan" aria-pressed="${s.plan}" title="${s.plan ? L("Switch to Code mode", "切換到程式模式") : L("Switch to Plan mode", "切換到規劃模式")}">${icon(s.plan ? "BookOpen" : "CodeXml", 14)}${t(s.plan ? "Plan" : "Code")}</button><span class="spacer"></span><button type="button" class="icon-button" data-action="toggle-usage" aria-controls="chat-status" aria-expanded="${usageOpen}" title="${usageLabel}" aria-label="${usageLabel}"><i class="context-ring" aria-hidden="true"></i></button>${button("attach-menu", "Plus", t("Add attachment"), 'aria-haspopup="menu" aria-expanded="false"')}<button class="send" data-action="send" ${running ? 'data-queue="1"' : ""} aria-label="${running ? L("Append message", "追加訊息") : t("Send message")}" title="${running ? L("Append after this turn", "在目前回合後追加") : t("Send") + " (" + sendKey + ")"}">${icon("ArrowUp", 16)}</button>${running ? `<button class="send stop-turn" type="button" data-action="stop" title="${t("Stop")}" aria-label="${t("Stop")}">${icon("Square", 12)}</button>` : ""}</div></div>`;
  const p = $("#prompt");
  const more = el.querySelector(".more-attachments");
  if (more) {
    const extra = clips.length - visibleClips;
    function showAll(open) {
      el.querySelectorAll(".chip").forEach((c, i) => {
        c.hidden = i >= visibleClips && !open;
      });
      more.setAttribute("aria-expanded", open);
      more.textContent = open
        ? L("Show less", "收合附件")
        : L("Show " + extra + " more", "另有 " + extra + " 個附件");
    }
    showAll(expanded);
    more.onclick = () => showAll(more.getAttribute("aria-expanded") !== "true");
  }
  p.value = localStorage.getItem("draft." + chat) || "";
  if (p.value.trim() === s.namingPrompts.get(chat)?.prompt) p.value = "";
  const box = el.querySelector(".composer-box");
  const grow = () => {
    p.style.height = "auto";
    p.style.height = Math.min(190, Math.max(76, p.scrollHeight)) + "px";
  };
  const sendButton = box.querySelector('[data-action="send"]');
  const ready = () => {
    sendButton.disabled = busyFiles(chat) || (!p.value.trim() && !clips.length);
    sendButton.hidden = running && !p.value.trim() && !clips.length;
  };
  ready();
  p.oninput = () => {
    ready();
    localStorage.setItem("draft." + chat, p.value);
    grow();
  };
  p.onfocus = () => {
    box.dataset.editing = "true";
  };
  p.onblur = () => {
    delete box.dataset.editing;
  };
  grow();
  p.onkeydown = (e) => {
    if (
      e.key !== "Enter" ||
      e.shiftKey ||
      e.altKey ||
      e.isComposing ||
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
  const handle = (f) => addFile(s, f, refresh).catch(toast);
  p.onpaste = (e) => {
    const data = e.clipboardData;
    if (!data) return;
    const image = [...data.files].find((f) => f.type.startsWith("image/"));
    if (image) {
      e.preventDefault();
      handle(image);
      return;
    }
    const text = data.getData("text/plain");
    if (s.settings.long_paste !== "off" && [...text].length > 5000) {
      e.preventDefault();
      handle(
        new File([text], L("Pasted text.txt", "貼上的文字.txt"), {
          type: "text/plain",
        }),
      );
    }
  };

  box.ondragover = (e) => {
    if (e.dataTransfer.types.includes("Files")) e.preventDefault();
  };
  box.ondrop = (e) => {
    if (e.dataTransfer.files.length) {
      e.preventDefault();
      for (const f of e.dataTransfer.files) handle(f);
    }
  };
}
