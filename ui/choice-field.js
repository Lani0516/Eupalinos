import { esc, icon, toast } from "./common.js";

// A named field participates in FormData. The button exposes the same value to
// preference and toolbar change handlers that do not belong to a form.
export function choiceField({
  label,
  value,
  items,
  id,
  name,
  pref,
  option,
  leading,
  variant = "",
  disabled = false,
}) {
  const selected = items.find(([key]) => key === String(value)) ||
    items[0] || ["", ""];
  const [key, caption] = selected;
  const attributes = Object.entries({
    id,
    "data-pref": pref,
    "data-option": option,
  })
    .filter(([, v]) => v != null)
    .map(([k, v]) => `${k}="${esc(v)}"`)
    .join(" ");
  return `<span class="choice-field ${esc(variant)}">${name ? `<input type="hidden" name="${esc(name)}" value="${esc(key)}">` : ""}<button type="button" class="choice-trigger" ${attributes} value="${esc(key)}" data-choice-label="${esc(label)}" data-choice-items="${esc(JSON.stringify(items))}" aria-label="${esc(label + " · " + caption)}" aria-haspopup="listbox" aria-expanded="false" ${disabled || !items.some(([, , unavailable]) => !unavailable) ? "disabled" : ""}>${leading ? `<span class="choice-leading">${icon(leading, 15)}</span>` : ""}<span class="choice-caption">${esc(caption)}</span>${icon("ChevronDown", 13)}</button></span>`;
}

export function installChoiceFields() {
  let request = 0;
  async function open(button, key) {
    const generation = ++request;
    try {
      const { openChoiceMenu } = await import("./choice-menu.js");
      if (
        generation === request &&
        button.isConnected &&
        !button.disabled &&
        !button.closest("[inert],[hidden]")
      )
        openChoiceMenu(button, key);
    } catch (error) {
      toast(error);
    }
  }
  document.addEventListener(
    "click",
    (e) => {
      const button = e.target.closest?.(".choice-trigger");
      if (!button || button.disabled) return;
      e.preventDefault();
      e.stopPropagation();
      open(button, e.detail === 0 ? "Enter" : undefined);
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (e) => {
      const button = e.target.closest?.(".choice-trigger");
      if (
        !button ||
        button.disabled ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      )
        return;
      if (
        !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) &&
        (e.key.length !== 1 || e.key === " ")
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      open(button, e.key);
    },
    true,
  );
}
