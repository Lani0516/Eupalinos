import { esc, icon } from "./common.js";

let active = null;
export function closePicker(restore = false) {
  active?.close(restore);
}

export function searchField(label, extraClass = "") {
  return `<label class="choice-search ${extraClass}">${icon("Search", 16)}<input type="search" placeholder="${esc(label)}" aria-label="${esc(label)}" autocomplete="off" spellcheck="false"></label>`;
}

export function choiceRow(
  attrs,
  label,
  { mark = "", detail = "", suffix = "", checked, title = label } = {},
) {
  return `<button type="button" class="choice-row" ${attrs} title="${esc(title)}" ${checked === undefined ? "" : `aria-pressed="${checked}"`}>${mark}<span class="choice-label">${esc(label)}</span>${detail ? `<small>${esc(detail)}</small>` : ""}${suffix}${checked ? icon("Check", 15) : ""}</button>`;
}

// Keep the search field in the keyboard loop. Enter on a focused button is native.
export function listKeys(e, input, rows) {
  if (
    e.defaultPrevented ||
    e.isComposing ||
    e.keyCode === 229 ||
    e.metaKey ||
    e.altKey ||
    e.ctrlKey ||
    e.shiftKey
  )
    return;
  const index = rows.indexOf(e.target);
  if (index < 0 && e.target !== input) return;
  if (e.key === "Enter" && e.target === input) {
    e.preventDefault();
    if (!e.repeat) rows[0]?.click();
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const next =
      e.key === "ArrowDown"
        ? index + 1
        : index < 0
          ? rows.length - 1
          : index - 1;
    (rows[next] || input)?.focus();
  }
}

// Mount inside the current modal's top layer, or under body for a chat toolbar.
export function showPicker(
  trigger,
  panel,
  {
    above = false,
    resolveAnchor = () => trigger,
    remove = false,
    point,
    focusTarget,
  } = {},
) {
  if (active?.panel === panel) {
    closePicker(true);
    return false;
  }
  closePicker();
  const dialog = trigger.closest("dialog");
  const abort = new AbortController();
  const listen = (el, type, fn, capture = false) =>
    el?.addEventListener(type, fn, { capture, signal: abort.signal });
  let anchor = trigger;
  function markAnchor(open) {
    anchor.toggleAttribute("data-popup-open", open);
    if (anchor.hasAttribute("aria-haspopup")) {
      anchor.setAttribute("aria-expanded", String(open));
      if (open) anchor.setAttribute("aria-controls", panel.id);
    }
  }
  function close(restore) {
    if (abort.signal.aborted) return;
    abort.abort();
    observer.disconnect();
    panel.hidden = true;
    markAnchor(false);
    if (remove) panel.remove();
    active = null;
    if (restore)
      (focusTarget?.isConnected ? focusTarget : anchor).focus({
        preventScroll: true,
      });
  }
  function position() {
    const next = resolveAnchor();
    if (
      !next?.isConnected ||
      next.closest("[inert]") ||
      !panel.isConnected ||
      (dialog && !dialog.open)
    )
      return close(false);
    if (next !== anchor) markAnchor(false);
    anchor = next;
    markAnchor(true);
    const r = anchor.getBoundingClientRect();
    const margin = 8,
      gap = 5;
    if (point) {
      panel.style.maxHeight = innerHeight - 2 * margin + "px";
      panel.style.left =
        Math.max(
          margin,
          Math.min(point.x, innerWidth - panel.offsetWidth - margin),
        ) + "px";
      panel.style.top =
        Math.max(
          margin,
          Math.min(point.y, innerHeight - panel.offsetHeight - margin),
        ) + "px";
      return;
    }
    const belowRoom = innerHeight - margin - r.bottom - gap;
    const aboveRoom = r.top - gap - margin;
    const up = above
      ? aboveRoom >= 180 || aboveRoom > belowRoom
      : belowRoom < 180 && aboveRoom > belowRoom;
    panel.style.maxHeight = Math.max(0, up ? aboveRoom : belowRoom) + "px";
    panel.style.left =
      Math.max(
        margin,
        Math.min(r.left, innerWidth - panel.offsetWidth - margin),
      ) + "px";
    panel.style.top = up ? "auto" : r.bottom + gap + "px";
    panel.style.bottom = up ? innerHeight - r.top + gap + "px" : "auto";
  }
  const observer = new MutationObserver(() => {
    if (!anchor.isConnected || !panel.isConnected) position();
  });
  const host = dialog || document.body;
  if (!panel.isConnected) host.append(panel);
  panel.hidden = false;
  active = { panel, close };
  position();
  observer.observe(host, { childList: true, subtree: true });
  // WebKit can focus the parent dialog before delivering a button's click.
  // Keep focus in the menu throughout a mouse selection, including rows
  // drawn beyond the dialog bounds. Keyboard navigation still moves focus.
  if (dialog)
    listen(panel, "mousedown", (event) => {
      if (event.button === 0 && event.target.closest("button"))
        event.preventDefault();
    });
  const outside = (e) => {
    if (!panel.contains(e.target) && !anchor.contains(e.target)) close(false);
  };
  listen(
    document,
    "pointerdown",
    (event) => {
      if (event.target === dialog) {
        // The first backdrop click dismisses the open picker and keeps the draft.
        dialog.addEventListener(
          "click",
          (click) => {
            if (click.target === dialog) click.stopImmediatePropagation();
          },
          { capture: true, once: true },
        );
      }
      outside(event);
    },
    true,
  );
  listen(document, "focusin", outside, true);
  listen(panel, "keydown", (e) => {
    if (
      e.key !== "Escape" ||
      e.defaultPrevented ||
      e.isComposing ||
      e.keyCode === 229
    )
      return;
    e.preventDefault();
    e.stopPropagation();
    close(true);
  });
  listen(dialog, "close", () => {
    if (!dialog.open) close(false);
  });
  listen(dialog, "cancel", (e) => {
    e.preventDefault();
    close(true);
  });
  listen(window, "resize", position);
  listen(dialog, "animationend", (e) => {
    if (e.target === dialog) position();
  });
  listen(
    window,
    "scroll",
    (e) => {
      if (panel.contains(e.target)) return;
      if (point && e.target.contains?.(anchor)) close(false);
      else position();
    },
    true,
  );
  panel
    .querySelector("input[type=search], button:not(:disabled)")
    ?.focus({ preventScroll: true });
  return true;
}

export function actionMenu(trigger, label, content, options = {}) {
  if (trigger.hasAttribute("data-popup-open") && !options.point)
    return closePicker(true);
  const panel = document.createElement("section");
  panel.id = "action-menu";
  panel.className = "choice-panel action-menu";
  panel.setAttribute("role", "menu");
  panel.setAttribute("aria-label", label);
  panel.innerHTML =
    (options.context
      ? `<p class="action-context" aria-hidden="true" title="${esc(label)}">${esc(label)}</p>`
      : "") + content;
  const buttons = [...panel.querySelectorAll("button")];
  for (const b of buttons) {
    b.setAttribute("role", "menuitem");
    b.tabIndex = -1;
  }
  const rows = buttons.filter((b) => !b.disabled);
  panel.onkeydown = (e) => {
    if (e.isComposing || e.altKey || e.metaKey || e.ctrlKey) return;
    const i = rows.indexOf(e.target);
    const keys = {
      ArrowDown: (i + 1) % rows.length,
      ArrowUp: (i + rows.length - 1) % rows.length,
      Home: 0,
      End: rows.length - 1,
    };
    if (Object.hasOwn(keys, e.key)) {
      e.preventDefault();
      rows[keys[e.key]].focus();
    } else if (e.key === "Tab") closePicker(true);
  };
  panel.onclick = (e) => {
    if (e.target.closest("[data-action]")) closePicker(true);
  };
  showPicker(trigger, panel, { ...options, remove: true });
}
