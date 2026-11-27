import { $, esc, icon, button, call, toast } from "./common.js";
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
export function modelFor(s) {
  return s.settings["model_" + s.chat?.provider] ?? s.settings.model ?? "";
}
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
export function takeNext(chat) {
  if (!armed.has(chat)) return;
  const next = pending(chat).shift();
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
  if (slot?.dataset.chat === chat)
    slot.innerHTML = strip(chat, slot.dataset.provider);
}
function strip(chat, provider) {
  const data = totals.get(chat),
    u = data?.total || {},
    last = data?.last || {};
  const meter =
    last.context_used != null && last.context_max > 0
      ? number(last.context_used) +
        " / " +
        number(last.context_max) +
        " · " +
        Math.round((100 * last.context_used) / last.context_max) +
        "%"
      : "—";
  const group = (title, detail, hint, action, g = "") =>
    `<button data-action="${action}" title="${esc(hint)}"><small>${title}</small><b>${g}${esc(detail)}</b></button>`;
  return (
    group(
      L("Context", "上下文"),
      meter,
      last.context_max
        ? `${last.context_used} / ${last.context_max}`
        : L(
            "Context window not reported by this CLI",
            "此 CLI 未回報上下文視窗",
          ),
      "usage-page",
      '<i class="dot-meter"></i>',
    ) +
    group(
      t("Usage"),
      u.input == null && u.output == null
        ? "—"
        : number((u.input || 0) + (u.output || 0)) +
            (u.cost != null ? " · $" + Number(u.cost).toFixed(2) : ""),
      L("Recorded tokens in this chat", "此聊天的 token 紀錄"),
      "usage-page",
    ) +
    group(
      L("Limits", "額度"),
      last.limit_used == null ? "—" : Math.round(last.limit_used) + "%",
      L(
        "Account quota is managed by the CLI provider",
        "帳號額度由 CLI 供應商管理",
      ),
      "usage-page",
    ) +
    group(
      L("Auth", "認證"),
      last.auth || provider + " CLI",
      L("Uses the CLI’s configured authentication", "沿用 CLI 的認證設定"),
      "agent-options",
    )
  );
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
    model = esc(modelFor(s) || provider);
  el.innerHTML = `${s.settings.usage_strip !== "off" ? `<div class="status-strip" id="chat-status" data-chat="${chat}" data-provider="${esc(provider)}">${strip(chat, provider)}</div>` : ""}<div class="composer-box"><textarea id="prompt" aria-label="${t("Message")}" placeholder="${L("Message " + provider + "…", "傳訊息給 " + provider + "⋯")}"></textarea>
 <div class="chips">${clips.map((c) => `<span class="chip">${c.thumb ? `<img alt="" src="${esc(c.thumb)}">` : icon("File", 13)}<span class="chip-name" title="${esc(c.name)}">${esc(c.name)}</span>${button("remove-clip", "X", L("Remove attachment", "移除附件"), `data-path="${esc(c.path)}"`)}</span>`).join("")}</div>
 ${queued ? `<div class="queue-status">${L(queued + " queued", queued + " 則待送訊息")} ${!running ? '<button data-action="resume-queue">' + L("Resume", "繼續傳送") + "</button>" : ""} · <button data-action="clear-queue">${t("Cancel")}</button></div>` : ""}
 <div class="compose-foot"><button class="text-button model-control" data-action="agent-options" title="${model}">${icon("Bot", 15)}<span class="model-name">${model}</span>${icon("ChevronDown", 12)}</button><button class="text-button" data-action="plan">${icon("BookOpen", 14)}${t(s.plan ? "Plan" : "Code")}</button><span class="spacer"></span>${running ? button("stop", "Square", t("Stop")) : ""}${button("attach-menu", "Plus", t("Add attachment"))}<button class="send" data-action="send" aria-label="${t("Send message")}" title="${running ? L("Send follow-up", "傳送後續訊息") : t("Send")}">${icon(running ? "ListEnd" : "ArrowUp", 18)}</button></div></div>`;
  const p = $("#prompt");
  p.value = localStorage.getItem("draft." + chat) || "";
  const box = el.querySelector(".composer-box");
  const grow = () => {
    p.style.height = "auto";
    p.style.height = Math.min(190, Math.max(76, p.scrollHeight)) + "px";
  };
  p.oninput = () => {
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
    if (e.key !== "Enter" || e.shiftKey || e.altKey || e.isComposing) return;
    if (s.settings.send_key === "command" && !e.metaKey && !e.ctrlKey) return;
    e.preventDefault();
    act(
      "send",
      e.metaKey && running ? { dataset: { queue: "1" } } : undefined,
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
