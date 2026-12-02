import { esc, icon } from "./common.js";
import { L } from "./locale.js";

// The stored draft is plain text with opaque attachment references. Never store
// clipboard HTML; only our own non-editable tokens enter the editing surface.
export const tokenFor = (id) => `\uFFFC${id}\uFFFC`;
const tokenPattern = /\uFFFC[^\uFFFC\s]+\uFFFC/g;
export function promptText(value, clips) {
  const byToken = new Map(
    clips.filter((c) => c.token).map((c) => [c.token, c]),
  );
  const used = new Set();
  const text = value.replace(tokenPattern, (token) => {
    const clip = byToken.get(token);
    if (!clip?.path)
      throw Error(L("An attachment is not ready yet.", "附件尚未準備完成。"));
    used.add(clip.path);
    const label = [clip.label !== clip.name ? clip.label : "", clip.name]
      .filter(Boolean)
      .join(" · ")
      .replace(/[\\[\]]/g, "\\$&")
      .replace(/[\r\n]/g, " ");
    return `[${label}](@${clip.path})`;
  });
  return [
    text.trim(),
    ...clips
      .filter((c) => !used.has(c.path))
      .map((c) => `${c.name} — @${c.path}`),
  ]
    .filter(Boolean)
    .join("\n");
}

export const promptMarkup = ({ id, name = "", placeholder, label }) =>
  `<div id="${id}" ${name ? `name="${name}"` : ""} class="prompt-editor" contenteditable="true" role="textbox" aria-multiline="true" aria-label="${esc(label)}" data-placeholder="${esc(placeholder)}" spellcheck="true" tabindex="0"></div>`;

function read(node) {
  if (node.nodeType === Node.TEXT_NODE)
    return node.data.replace(/\u00a0/g, " ");
  if (
    node.nodeType !== Node.ELEMENT_NODE &&
    node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE
  )
    return "";
  if (node.dataset?.token) return node.dataset.token;
  if (node.nodeName === "BR")
    return node.dataset?.tail !== undefined ? "" : "\n";
  let result = "";
  for (const child of node.childNodes) {
    const block = /^(DIV|P|LI)$/.test(child.nodeName);
    if (block && result && !result.endsWith("\n")) result += "\n";
    result += read(child);
    if (block && child.nextSibling && !result.endsWith("\n")) result += "\n";
  }
  // WebKit uses a sole BR as the caret placeholder in an empty editing host.
  if (
    node.classList?.contains("prompt-editor") &&
    node.childNodes.length === 1 &&
    node.firstChild.nodeName === "BR"
  )
    return "";
  return result;
}

function chipHTML(clip) {
  const label = clip.label || clip.name;
  return `<span class="inline-attachment" data-token="${esc(clip.token)}" contenteditable="false" draggable="false" title="${esc(clip.name)}" ${clip.pending ? 'aria-busy="true"' : ""}>${clip.thumb ? `<img src="${esc(clip.thumb)}" alt="" draggable="false">` : icon(clip.pending ? "LoaderCircle" : clip.mime?.startsWith("image/") ? "ImagePlus" : "FileText", 15)}<span>${esc(label)}</span></span>`;
}

export function mountPromptEditor(
  element,
  { value = "", clips = [], change, preview } = {},
) {
  let registry = new Map(clips.filter((c) => c.token).map((c) => [c.token, c]));
  let savedRange,
    composing = false,
    editing = 0,
    beforeInput,
    compositionStart,
    lastSnapshot,
    typing,
    nativeHistory;
  const past = [],
    future = [];
  const ownRange = () => {
    const selection = window.getSelection();
    if (!selection?.rangeCount) return null;
    const range = selection.getRangeAt(0);
    return element.contains(range.commonAncestorContainer) ? range : null;
  };
  function remember() {
    const range = ownRange();
    if (range) savedRange = range.cloneRange();
  }
  function restore() {
    element.focus({ preventScroll: true });
    const range =
      savedRange && element.contains(savedRange.commonAncestorContainer)
        ? savedRange
        : document.createRange();
    if (range !== savedRange) {
      range.selectNodeContents(element);
      range.collapse(false);
    }
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
  function changed() {
    // WebKit strips contenteditable from insertHTML fragments. Reassert atomic
    // chips after native edits (including undo) so their captions stay intact.
    for (const chip of element.querySelectorAll("[data-token]")) {
      chip.contentEditable = "false";
      chip.draggable = false;
    }
    element.dataset.empty = String(!read(element));
    remember();
    const tokens = new Set(read(element).match(tokenPattern) || []);
    change?.(
      read(element),
      [...tokens].map((t) => registry.get(t)).filter(Boolean),
    );
  }
  function render(text) {
    const pieces = String(text).split(/(\uFFFC[^\uFFFC\s]+\uFFFC)/g);
    element.innerHTML = pieces
      .map((p) => (registry.has(p) ? chipHTML(registry.get(p)) : esc(p)))
      .join("");
    element.dataset.empty = String(!text);
    savedRange = null;
  }
  function snapshot() {
    return { value: read(element), selection: selectionOffsets() };
  }
  function record(before, type) {
    const after = snapshot();
    if (before && before.value !== after.value) {
      const continuous =
        /^(insertText|deleteContentBackward|deleteContentForward)$/.test(type);
      const merge =
        continuous &&
        typing?.type === type &&
        Date.now() - typing.time < 750 &&
        before.selection[0] === before.selection[1] &&
        before.selection[0] === typing.end;
      if (!merge) past.push(before);
      if (past.length > 80) past.shift();
      future.length = 0;
      typing = continuous
        ? { type, time: Date.now(), end: after.selection[1] }
        : null;
    }
    lastSnapshot = after;
  }
  function restoreSnapshot(next) {
    typing = null;
    render(next.value);
    element.focus({ preventScroll: true });
    setSelection(...next.selection);
    changed();
    lastSnapshot = snapshot();
  }
  function history(redo, before) {
    const from = redo ? future : past,
      to = redo ? past : future;
    const next = from.pop();
    if (!next) {
      if (before) restoreSnapshot(before);
      return;
    }
    to.push(before || snapshot());
    restoreSnapshot(next);
  }
  function offset(container, end) {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.setEnd(container, end);
    return read(range.cloneContents()).length;
  }
  function selectionOffsets() {
    const range = ownRange();
    if (!range) return [read(element).length, read(element).length];
    return [
      offset(range.startContainer, range.startOffset),
      offset(range.endContainer, range.endOffset),
    ];
  }
  function setSelection(start, end = start) {
    const range = document.createRange();
    function point(n) {
      let found;
      function walk(node) {
        if (found) return;
        if (node.nodeType === Node.TEXT_NODE) {
          const begin = offset(node, 0);
          if (begin + node.length >= n)
            found = [node, Math.min(node.length, Math.max(0, n - begin))];
        } else if (node.dataset?.token || node.nodeName === "BR") {
          const i = [...node.parentNode.childNodes].indexOf(node);
          const before = offset(node.parentNode, i),
            after = offset(node.parentNode, i + 1);
          if (after >= n) found = [node.parentNode, n <= before ? i : i + 1];
        } else for (const child of node.childNodes) walk(child);
      }
      walk(element);
      return found || [element, element.childNodes.length];
    }
    // Resolve at text-node granularity below; avoid walking every character of
    // long drafts when callers only need to move the caret to the end.
    if (start >= read(element).length) {
      range.selectNodeContents(element);
      range.collapse(false);
    } else {
      const a = point(Math.max(0, start)),
        b = point(Math.max(start, end));
      range.setStart(...a);
      range.setEnd(...b);
    }
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(range);
    remember();
  }
  function insert(text, html = false) {
    restore();
    const before = snapshot();
    editing++;
    try {
      document.execCommand(html ? "insertHTML" : "insertText", false, text);
    } finally {
      editing--;
    }
    changed();
    record(before, "insertFromPaste");
  }
  const api = {
    remember,
    focus: restore,
    undo: () => history(false),
    redo: () => history(true),
    insertText: (text) => insert(text),
    // A paste is its own undo step, even when it follows ordinary typing.
    pasteText: (text) =>
      insert(
        `<span data-paste="">${esc(text).replace(/\n/g, '<br data-line="">')}</span>`,
        true,
      ),
    insertClips(added) {
      if (!added.length) return;
      for (const clip of added) registry.set(clip.token, clip);
      insert(added.map(chipHTML).join(" ") + "&nbsp;", true);
    },
    remove(clip) {
      const before = snapshot();
      const nodes = [...element.querySelectorAll("[data-token]")].filter(
        (n) => n.dataset.token === clip.token,
      );
      for (const node of nodes.reverse()) {
        const range = document.createRange();
        range.selectNode(node);
        savedRange = range;
        restore();
        editing++;
        try {
          document.execCommand("delete");
        } finally {
          editing--;
        }
      }
      changed();
      record(before, "removeAttachment");
    },
    update(next) {
      for (const c of next) if (c.token) registry.set(c.token, c);
      for (const node of element.querySelectorAll("[data-token]")) {
        node.contentEditable = "false";
        node.draggable = false;
        const c = registry.get(node.dataset.token);
        if (c) {
          const template = document.createElement("template");
          template.innerHTML = chipHTML(c);
          const replacement = template.content.firstChild;
          if (node.innerHTML !== replacement.innerHTML)
            node.innerHTML = replacement.innerHTML;
          if (c.pending) node.setAttribute("aria-busy", "true");
          else node.removeAttribute("aria-busy");
        }
      }
      element.dataset.empty = String(!read(element));
    },
    get composing() {
      return composing;
    },
  };
  // Keep the small text-control contract used by the app's draft/focus helpers.
  Object.defineProperties(element, {
    value: {
      get: () => read(element),
      set(text) {
        render(text);
        past.length = future.length = 0;
        typing = null;
        lastSnapshot = snapshot();
      },
    },
    selectionStart: { get: () => selectionOffsets()[0] },
    selectionEnd: { get: () => selectionOffsets()[1] },
  });
  element.setSelectionRange = setSelection;
  element.select = () => setSelection(0, read(element).length);
  element.editor = api;
  element.addEventListener("input", (e) => {
    if (nativeHistory) return;
    const before = beforeInput || lastSnapshot;
    changed();
    if (!editing && !composing) record(before, e.inputType || "input");
    beforeInput = null;
  });
  element.addEventListener("keyup", remember);
  element.addEventListener("pointerup", remember);
  element.addEventListener("blur", remember);
  element.addEventListener("compositionstart", () => {
    compositionStart = snapshot();
    composing = true;
  });
  element.addEventListener("compositionend", () => {
    composing = false;
    changed();
    record(compositionStart, "composition");
  });
  element.addEventListener("beforeinput", (e) => {
    if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
      e.preventDefault();
      // WebKit can emit several non-cancellable undo events for a single native
      // command. Reconcile once, after that command finishes changing the DOM.
      if (!nativeHistory) {
        nativeHistory = {
          redo: e.inputType === "historyRedo",
          before: snapshot(),
        };
        queueMicrotask(() => {
          const action = nativeHistory;
          nativeHistory = null;
          history(action.redo, action.before);
        });
      }
      return;
    }
    if (!editing && !composing) beforeInput = snapshot();
    if (e.inputType?.startsWith("format")) e.preventDefault();
  });
  element.addEventListener("keydown", (e) => {
    if (
      !composing &&
      !e.isComposing &&
      (e.metaKey || e.ctrlKey) &&
      !e.altKey &&
      e.key.toLowerCase() === "z"
    ) {
      e.preventDefault();
      e.stopPropagation();
      history(e.shiftKey);
    }
  });
  element.addEventListener("click", (e) => {
    const token = e.target.closest("[data-token]");
    const clip = token && registry.get(token.dataset.token);
    if (clip && !clip.pending) {
      remember();
      preview?.(clip);
    }
  });
  element.addEventListener("copy", (e) => {
    const range = ownRange();
    if (!range || range.collapsed || !e.clipboardData) return;
    e.preventDefault();
    const text = read(range.cloneContents()).replace(tokenPattern, (t) => {
      const c = registry.get(t);
      return c?.path ? "@" + c.path : c?.name || "";
    });
    e.clipboardData.setData("text/plain", text);
  });
  render(value);
  lastSnapshot = snapshot();
  return api;
}
