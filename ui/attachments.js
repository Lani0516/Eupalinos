import { call, esc, icon } from "./common.js";
import { L, t } from "./locale.js";
import { tokenFor } from "./prompt-editor.js";

export const attachmentAccept =
  "image/png,image/jpeg,image/gif,image/webp,text/*,.md,.txt,.json,.csv,.js,.ts,.py,.rs,.log";
const maxSize = 8 * 1024 * 1024;
export const fileSize = (size) =>
  size >= 1024 * 1024
    ? (size / 1024 / 1024).toFixed(1) + " MB"
    : Math.max(1, Math.round((size || 0) / 1024)) + " KB";

async function thumbnail(bytes, mime) {
  if (!mime.startsWith("image/")) return "";
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 280 / image.width, 120 / image.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}
async function prepare(file) {
  const data = new Uint8Array(await file.arrayBuffer());
  const first = [...data.slice(0, 12)],
    chars = String.fromCharCode(...first);
  let mime =
    first.slice(0, 8).join() === "137,80,78,71,13,10,26,10"
      ? "image/png"
      : first.slice(0, 3).join() === "255,216,255"
        ? "image/jpeg"
        : chars.startsWith("GIF8")
          ? "image/gif"
          : chars.startsWith("RIFF") && chars.slice(8) === "WEBP"
            ? "image/webp"
            : "";
  if (!mime) {
    if (
      file.type.startsWith("image/") ||
      file.type === "application/pdf" ||
      data.includes(0)
    )
      throw Error(
        L(
          "Use a PNG, JPEG, GIF, WebP image or a text file.",
          "請使用 PNG、JPEG、GIF、WebP 圖片或文字檔。",
        ),
      );
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(data);
    } catch {
      throw Error(
        L(
          "This file is not UTF-8 text or a supported image.",
          "這個檔案不是 UTF-8 文字或支援的圖片。",
        ),
      );
    }
    mime = "text/plain";
  }
  let binary = "";
  for (let i = 0; i < data.length; i += 32768)
    binary += String.fromCharCode(...data.subarray(i, i + 32768));
  return { bytes: btoa(binary), mime, thumb: await thumbnail(data, mime) };
}

export function createAttachments({
  initial = [],
  root,
  editor,
  changed,
  refresh,
}) {
  let entries = initial.map((c) => ({ ...c, pending: false })),
    error = "";
  let imageNumber = Math.max(0, ...initial.map((c) => c.number || 0));
  const notify = () => {
    changed?.(entries);
    refresh?.();
  };
  const api = {
    connect(callbacks) {
      ({ root, editor, changed, refresh } = callbacks);
    },
    get clips() {
      return entries;
    },
    get pending() {
      return entries.some((c) => c.pending);
    },
    get error() {
      return error;
    },
    clearError() {
      error = "";
      refresh?.();
    },
    clear(sent) {
      entries = entries.filter((c) => !sent.some((p) => p.path === c.path));
      imageNumber = Math.max(0, ...entries.map((c) => c.number || 0));
      notify();
    },
    restore(sent) {
      const restored = new Set(sent.map((c) => c.token || c.path));
      entries = [
        ...sent,
        ...entries.filter((c) => !restored.has(c.token || c.path)),
      ];
      imageNumber = Math.max(imageNumber, ...sent.map((c) => c.number || 0));
      notify();
    },
    reconcile(active) {
      const next = [...entries.filter((c) => !c.token), ...active];
      if (
        next.length === entries.length &&
        next.every((c, i) => c === entries[i])
      )
        return;
      entries = next;
      notify();
    },
    remove(clip) {
      if (clip.token) editor()?.remove(clip);
      entries = entries.filter(
        (c) => c !== clip && (!clip.path || c.path !== clip.path),
      );
      notify();
    },
    async add(files) {
      error = "";
      const added = [];
      for (const file of files) {
        if (file.size > maxSize) {
          error = L(
            "Each attachment can be up to 8 MiB.",
            "每個附件上限為 8 MiB。",
          );
          continue;
        }
        if (entries.length >= 8) {
          error = L(
            "Attach up to eight files per message.",
            "每則訊息最多可附加八個檔案。",
          );
          break;
        }
        const image = file.type.startsWith("image/");
        const number = image ? ++imageNumber : 0;
        const clip = {
          token: tokenFor(crypto.randomUUID()),
          name: file.name || L("Pasted image.png", "貼上的圖片.png"),
          mime: file.type,
          size: file.size,
          number,
          label: image ? L(`image #${number}`, `圖片 #${number}`) : file.name,
          pending: true,
        };
        entries.push(clip);
        added.push({ file, clip });
      }
      editor()?.insertClips(added.map((a) => a.clip));
      notify();
      await Promise.all(
        added.map(async ({ file, clip }) => {
          try {
            const prepared = await prepare(file);
            const rootId = root?.();
            const stored = rootId
              ? await call("attachment", {
                  root: rootId,
                  bytes: prepared.bytes,
                  kind: prepared.mime.startsWith("image/") ? "image" : "text",
                })
              : { bytes: prepared.bytes };
            Object.assign(clip, stored, {
              mime: prepared.mime,
              thumb: prepared.thumb,
              pending: false,
            });
            if (clip.mime.startsWith("image/") && !clip.number) {
              clip.number = ++imageNumber;
              clip.label = L(`image #${clip.number}`, `圖片 #${clip.number}`);
            }
          } catch (e) {
            error =
              clip.name + ": " + String(e instanceof Error ? e.message : e);
            api.remove(clip);
          } finally {
            clip.pending = false;
            editor()?.update(entries);
            notify();
          }
        }),
      );
    },
    async store(rootId) {
      for (const clip of entries) {
        if (clip.path) continue;
        if (!clip.bytes)
          throw Error(
            L(
              "An attachment was interrupted. Remove it and attach it again.",
              "附件處理曾中斷，請移除後重新加入。",
            ),
          );
        clip.pending = true;
        notify();
        try {
          Object.assign(
            clip,
            await call("attachment", {
              root: rootId,
              bytes: clip.bytes,
              kind: clip.mime.startsWith("image/") ? "image" : "text",
            }),
          );
          delete clip.bytes;
        } finally {
          clip.pending = false;
          editor?.()?.update(entries);
          notify();
        }
      }
    },
    pick() {
      editor()?.remember();
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.accept = attachmentAccept;
      input.onchange = () => api.add([...input.files]);
      input.click();
    },
    preview(clip) {
      return previewAttachment(clip, root?.());
    },
  };
  return api;
}

export function bindAttachmentInput(
  input,
  surface,
  attachments,
  longPaste = () => true,
) {
  input.addEventListener("paste", (e) => {
    const data = e.clipboardData;
    if (!data) return;
    const files = [...data.files];
    const text = data.getData("text/plain");
    if (!files.length && !text) return;
    e.preventDefault();
    if (files.length) attachments.add(files);
    else if (longPaste() && [...text].length > 5000)
      attachments.add([
        new File([text], L("Pasted text.txt", "貼上的文字.txt"), {
          type: "text/plain",
        }),
      ]);
    else input.editor.pasteText(text);
  });
  let depth = 0;
  surface.addEventListener("dragenter", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    depth++;
    surface.dataset.fileOver = "true";
  });
  surface.addEventListener("dragover", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  surface.addEventListener("dragleave", (e) => {
    if (!e.dataTransfer?.types.includes("Files")) return;
    if (--depth <= 0) {
      depth = 0;
      delete surface.dataset.fileOver;
    }
  });
  surface.addEventListener("drop", (e) => {
    depth = 0;
    delete surface.dataset.fileOver;
    const files = [...(e.dataTransfer?.files || [])];
    const text = e.dataTransfer?.getData("text/plain");
    if (!files.length && !text) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const range = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (range && input.contains(range.startContainer)) {
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      input.editor.remember();
    }
    if (files.length) attachments.add(files);
    else input.editor.pasteText(text);
  });
  surface.dataset.dropHint = L(
    "Drop images or text files here",
    "將圖片或文字檔放在這裡",
  );
}

export function paintAttachments(
  container,
  controller,
  id = "draft-attachments",
) {
  const focused = document.activeElement;
  const activeToken = focused?.closest("[data-clip]")?.dataset.clip;
  const activeAction = focused?.dataset.clipAction;
  const expanded =
    container
      .querySelector(".more-attachments")
      ?.getAttribute("aria-expanded") === "true";
  const clips = controller.clips;
  container.innerHTML = `<div class="chips" id="${id}" role="list" aria-label="${L("Attachments", "附件")}">${clips.map((c, i) => `<div class="chip" role="listitem" data-clip="${esc(c.token || c.path)}" ${!expanded && i >= 3 ? "hidden" : ""} ${c.pending ? 'aria-busy="true"' : ""}><button type="button" class="attachment-open" data-clip-action="preview" ${c.pending ? "disabled" : ""} aria-label="${esc(L("Preview ", "預覽 ") + c.name)}">${c.thumb ? `<img alt="" src="${esc(c.thumb)}" draggable="false">` : icon(c.pending ? "LoaderCircle" : "FileText", 19)}<span class="attachment-copy"><span class="chip-name" title="${esc(c.name)}">${esc(c.name)}</span><small>${c.pending ? L("Preparing…", "處理中⋯") : [c.label !== c.name ? c.label : "", c.size != null ? fileSize(c.size) : ""].filter(Boolean).join(" · ")}</small></span></button><button type="button" class="icon-button" data-clip-action="remove" aria-label="${esc(L("Remove ", "移除附件 ") + c.name)}" title="${esc(L("Remove ", "移除附件 ") + c.name)}">${icon("X", 13)}</button></div>`).join("")}</div>${clips.length > 3 ? `<button type="button" class="more-attachments" aria-controls="${id}" aria-expanded="${expanded}">${expanded ? L("Show less", "收合附件") : L(`+${clips.length - 3} more`, `另有 ${clips.length - 3} 個附件`)}</button>` : ""}${controller.error ? `<div class="attachment-error" role="alert"><span>${esc(controller.error)}</span><button type="button" data-clear-error aria-label="${t("Close")}">${icon("X", 14)}</button></div>` : ""}`;
  container.hidden = !clips.length && !controller.error;
  container.onclick = (e) => {
    const button = e.target.closest("button");
    if (!button) return;
    if (button.matches("[data-clear-error]")) return controller.clearError();
    if (button.matches(".more-attachments")) {
      const open = button.getAttribute("aria-expanded") !== "true";
      button.setAttribute("aria-expanded", String(open));
      button.textContent = open
        ? L("Show less", "收合附件")
        : L(`+${clips.length - 3} more`, `另有 ${clips.length - 3} 個附件`);
      container.querySelectorAll(".chip").forEach((node, i) => {
        node.hidden = !open && i >= 3;
      });
      return;
    }
    const key = button.closest("[data-clip]")?.dataset.clip;
    const clip = clips.find((c) => (c.token || c.path) === key);
    if (!clip) return;
    if (button.dataset.clipAction === "remove") controller.remove(clip);
    else controller.preview(clip);
  };
  if (
    activeToken &&
    container.contains(focused) === false &&
    !focused.isConnected
  )
    [...container.querySelectorAll("[data-clip]")]
      .find((n) => n.dataset.clip === activeToken)
      ?.querySelector(`[data-clip-action="${activeAction}"]`)
      ?.focus({ preventScroll: true });
}

export async function previewAttachment(clip, root) {
  if (clip.pending) return;
  const previous = document.activeElement;
  const dialog = document.createElement("dialog");
  dialog.className = "attachment-preview";
  dialog.setAttribute("aria-label", clip.name);
  dialog.innerHTML = `<header><strong>${esc(clip.name)}</strong><span class="spacer"></span><button type="button" aria-label="${t("Close")}">${icon("X", 18)}</button></header><div class="attachment-preview-body" role="status">${L("Loading preview…", "正在載入預覽⋯")}</div><footer>${esc(clip.label || "")}${clip.size != null ? " · " + fileSize(clip.size) : ""}</footer>`;
  dialog.querySelector("button").onclick = () => dialog.close();
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) dialog.close();
  });
  dialog.addEventListener(
    "close",
    () => {
      dialog.remove();
      if (previous?.isConnected) {
        if (previous.editor) previous.editor.focus();
        else previous.focus({ preventScroll: true });
      }
    },
    { once: true },
  );
  document.body.append(dialog);
  dialog.showModal();
  const body = dialog.querySelector(".attachment-preview-body");
  try {
    const result = clip.bytes
      ? clip
      : await call("attachment_preview", { root, path: clip.path });
    if (!dialog.open) return;
    const mime = result.mime || clip.mime;
    if (mime.startsWith("image/"))
      body.innerHTML = `<img alt="${esc(clip.name)}" src="data:${esc(mime)};base64,${result.bytes}">`;
    else {
      const text = new TextDecoder().decode(
        Uint8Array.from(atob(result.bytes), (c) => c.charCodeAt(0)),
      );
      body.innerHTML = `<pre>${esc(text.slice(0, 96000))}</pre>${text.length > 96000 ? `<p>${L("Preview limited to 96,000 characters. The full file will be sent.", "預覽顯示前 96,000 個字元，送出時會包含完整檔案。")}</p>` : ""}`;
    }
    body.removeAttribute("role");
  } catch (e) {
    body.textContent = String(e);
    body.setAttribute("role", "alert");
  }
}
