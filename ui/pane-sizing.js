import { $ } from "./common.js";
import { L, t } from "./locale.js";

export function installPaneSizing() {
  installDivider("#split-left", "--left", "leftSize", 165, 345, "Sidebar");
  installDivider("#split-right", "--right", "rightSize", 235, 530, "Inspector");
  installDivider("#term-resize", "--dock", "dockSize", 110, 550, "Terminal");
}

function installDivider(selector, property, key, min, max, label) {
  const layout = $("#layout"),
    root = document.documentElement;
  const handle = $(selector),
    pane = document.getElementById(handle.getAttribute("aria-controls"));
  const vertical = handle.getAttribute("aria-orientation") === "horizontal";
  const direction = selector === "#split-left" ? 1 : -1;
  const position = (e) => (vertical ? e.clientY : e.clientX);
  const size = () =>
    Math.round(vertical ? pane.clientHeight : pane.clientWidth);
  const limit = () =>
    vertical
      ? Math.min(max, Math.max(min, $("#inspector").clientHeight - 180))
      : Math.round(parseFloat(getComputedStyle(pane).maxWidth));
  const saved = Number(localStorage.getItem(key));
  if (saved >= 1 && saved <= max)
    root.style.setProperty(property, saved + "px");

  function sync() {
    const ceiling = limit();
    const value = Math.min(ceiling, size());
    handle.setAttribute("aria-valuemin", Math.min(min, ceiling));
    handle.setAttribute("aria-valuemax", ceiling);
    handle.setAttribute("aria-valuenow", value);
    handle.setAttribute(
      "aria-valuetext",
      L(`${value} pixels`, `${value} 像素`),
    );
    handle.setAttribute("aria-label", t(label));
    handle.title =
      t(label) +
      L(
        " · Drag or use arrow keys to resize. Double-click to reset.",
        " · 拖曳或按方向鍵調整大小，點兩下還原。",
      );
  }
  function setSize(value, ceiling = limit()) {
    const next = Math.round(
      Math.min(ceiling, Math.max(Math.min(min, ceiling), value)),
    );
    root.style.setProperty(property, next + "px");
    return next;
  }
  handle.onkeydown = (e) => {
    if (
      e.isComposing ||
      e.keyCode === 229 ||
      e.metaKey ||
      e.altKey ||
      e.ctrlKey
    )
      return;
    const offset = (e.shiftKey ? 48 : 12) * direction;
    const keys = vertical
      ? { ArrowUp: -offset, ArrowDown: offset }
      : { ArrowLeft: -offset, ArrowRight: offset };
    if (!(e.key in keys) && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const next =
      e.key === "Home" ? min : e.key === "End" ? limit() : size() + keys[e.key];
    localStorage.setItem(key, setSize(next));
  };
  handle.ondblclick = () => {
    root.style.removeProperty(property);
    localStorage.removeItem(key);
    sync();
  };
  handle.onpointerdown = (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    const start = position(e),
      initial = size(),
      ceiling = limit();
    let value;
    handle.setPointerCapture(e.pointerId);
    layout.classList.add("resizing");
    handle.onpointermove = (move) => {
      if (e.pointerId === move.pointerId)
        value = setSize(
          initial + direction * (position(move) - start),
          ceiling,
        );
    };
    handle.onlostpointercapture = () => {
      if (value !== undefined) localStorage.setItem(key, value);
      layout.classList.remove("resizing");
      handle.onpointermove = null;
      handle.onlostpointercapture = null;
    };
  };
  const observer = new ResizeObserver(sync);
  observer.observe(pane);
  observer.observe(layout);
  new MutationObserver(sync).observe(root, {
    attributes: true,
    attributeFilter: ["lang"],
  });
  sync();
}
