import { icon } from "./common.js";

let dismiss;
export function openChoiceMenu(trigger, openingKey) {
  dismiss?.();
  const parent = trigger.closest("dialog");
  if (parent && !parent.open) return;
  const choices = JSON.parse(trigger.dataset.choiceItems);
  const label = trigger.dataset.choiceLabel;
  // A separate top layer receives pointer events outside a parent dialog's bounds.
  const panel = document.createElement("dialog");
  panel.id = "choice-menu";
  panel.toggleAttribute("data-keyboard", Boolean(openingKey));
  panel.setAttribute("aria-label", label);
  const list = document.createElement("div");
  list.id = "choice-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", label);
  const enabled = [];
  for (const [value, caption, unavailable] of choices) {
    const row = document.createElement("button");
    row.type = "button";
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(value === trigger.value));
    row.value = value;
    row.disabled = !!unavailable;
    if (row.disabled) row.setAttribute("aria-disabled", "true");
    row.tabIndex = -1;
    const text = document.createElement("span");
    text.textContent = caption;
    row.append(text);
    if (value === trigger.value)
      row.insertAdjacentHTML("beforeend", icon("Check", 15));
    list.append(row);
    if (!row.disabled) enabled.push(row);
  }
  if (!enabled.length) return;
  panel.append(list);
  const abort = new AbortController();
  const observer = new MutationObserver(() => {
    if (
      !trigger.isConnected ||
      trigger.disabled ||
      trigger.closest("[inert],[hidden]") ||
      (parent && !parent.open)
    )
      close(false);
  });
  function close(restore = true) {
    abort.abort();
    observer.disconnect();
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-controls");
    if (panel.open) panel.close();
    panel.remove();
    dismiss = undefined;
    if (restore && trigger.isConnected && !trigger.disabled)
      trigger.focus({ preventScroll: true });
  }
  function choose(row) {
    const previous = trigger.value;
    const field = trigger.parentElement?.querySelector('input[type="hidden"]');
    close();
    if (
      !trigger.isConnected ||
      trigger.disabled ||
      row.disabled ||
      row.value === previous
    )
      return;
    const caption = row.firstElementChild.textContent;
    trigger.value = row.value;
    trigger.querySelector(".choice-caption").textContent = caption;
    trigger.setAttribute("aria-label", label + " · " + caption);
    if (field) field.value = row.value;
    (field || trigger).dispatchEvent(new Event("change", { bubbles: true }));
  }
  function position() {
    const r = trigger.getBoundingClientRect(),
      margin = 8,
      gap = 4;
    panel.style.minWidth =
      Math.min(innerWidth - 2 * margin, Math.max(156, r.width)) + "px";
    const below = innerHeight - r.bottom - gap - margin,
      above = r.top - gap - margin;
    const up = below < Math.min(list.scrollHeight + 10, 288) && above > below;
    panel.style.maxHeight =
      Math.max(0, Math.min(320, up ? above : below)) + "px";
    panel.style.left =
      Math.max(
        margin,
        Math.min(r.left, innerWidth - margin - panel.offsetWidth),
      ) + "px";
    panel.style.top = up ? "auto" : r.bottom + gap + "px";
    panel.style.bottom = up ? innerHeight - r.top + gap + "px" : "auto";
  }
  let prefix = "",
    typedAt = 0;
  function matchKey(key, index) {
    const now = performance.now();
    prefix = (now - typedAt < 650 ? prefix : "") + key.toLocaleLowerCase();
    typedAt = now;
    const repeating = [...prefix].every((c) => c === prefix[0]);
    const term = repeating ? prefix[0] : prefix;
    const from = repeating ? index + 1 : Math.max(index, 0);
    for (let n = 0; n < enabled.length; n++) {
      const row = enabled[(from + n) % enabled.length];
      if (row.textContent.trim().toLocaleLowerCase().startsWith(term))
        return row;
    }
  }
  function focus(row) {
    if (!row) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  let backdropDown = false;
  function outside(e) {
    if (e.target !== panel) return false;
    const r = panel.getBoundingClientRect();
    return (
      e.clientX < r.left ||
      e.clientX >= r.right ||
      e.clientY < r.top ||
      e.clientY >= r.bottom
    );
  }
  panel.onpointerdown = (e) => {
    panel.removeAttribute("data-keyboard");
    backdropDown = outside(e);
  };
  panel.onclick = (e) => {
    if (backdropDown && outside(e)) return close();
    const row = e.target.closest('[role="option"]');
    if (row && !row.disabled) choose(row);
  };
  panel.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  panel.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    panel.setAttribute("data-keyboard", "");
    if (e.key === "Tab") {
      e.stopPropagation();
      close();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const index = enabled.indexOf(document.activeElement);
    let next;
    switch (e.key) {
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        close();
        return;
      case "ArrowDown":
        next = enabled[(index + 1) % enabled.length];
        break;
      case "ArrowUp":
        next = enabled[(index - 1 + enabled.length) % enabled.length];
        break;
      case "Home":
        next = enabled[0];
        break;
      case "End":
        next = enabled.at(-1);
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        e.stopPropagation();
        if (index >= 0 && !e.repeat) choose(enabled[index]);
        return;
      default:
        if (e.key.length !== 1) return;
        next = matchKey(e.key, index);
    }
    e.preventDefault();
    e.stopPropagation();
    focus(next);
  };
  dismiss = close;
  document.body.append(panel);
  trigger.setAttribute("aria-controls", list.id);
  trigger.setAttribute("aria-expanded", "true");
  panel.showModal();
  position();
  const current = enabled.find((b) => b.value === trigger.value) || enabled[0];
  const first =
    openingKey === "Home"
      ? enabled[0]
      : openingKey === "End"
        ? enabled.at(-1)
        : openingKey?.length === 1
          ? matchKey(openingKey, -1)
          : current;
  focus(first || current);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["disabled", "inert", "hidden", "open"],
  });
  parent?.addEventListener(
    "close",
    () => {
      if (!parent.open) close(false);
    },
    { signal: abort.signal },
  );
  window.addEventListener("resize", position, { signal: abort.signal });
  window.addEventListener(
    "scroll",
    (e) => {
      if (!panel.contains(e.target instanceof Node ? e.target : null))
        position();
    },
    { capture: true, signal: abort.signal },
  );
}
