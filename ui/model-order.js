import { icon } from "./common.js";
export const grip = () =>
  `<i class="model-grip" aria-hidden="true">${icon("GripVertical", 14)}</i>`;

// Use pointer capture so native file drop handling does not intercept model drags.
export function bindModelDrag(root, source, destination, scroller, drop) {
  let gesture,
    target,
    suppressClick = false;
  const hit = (e) =>
    document.elementFromPoint(e.clientX, e.clientY)?.closest(destination);
  root.addEventListener("pointerdown", (e) => {
    const item = e.target.closest(".model-grip")?.closest(source);
    suppressClick = false;
    if (item && e.isPrimary && e.button === 0) {
      gesture = {
        item,
        pointer: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        dragging: false,
      };
      item.setPointerCapture(e.pointerId);
    }
  });
  root.addEventListener("pointermove", (e) => {
    if (!gesture || gesture.pointer !== e.pointerId) return;
    if (!gesture.dragging) {
      if (Math.hypot(e.clientX - gesture.x, e.clientY - gesture.y) < 5) return;
      gesture.dragging = true;
      gesture.item.classList.add("dragging");
    }
    const scroll = scroller();
    if (scroll) {
      const r = scroll.getBoundingClientRect();
      if (e.clientY < r.top + 28) scroll.scrollTop -= 16;
      if (e.clientY > r.bottom - 28) scroll.scrollTop += 16;
    }
    const next = hit(e);
    if (next !== target) {
      target?.classList.remove("drop-target");
      target = next && root.contains(next) ? next : null;
      target?.classList.add("drop-target");
    }
  });
  function finish(e) {
    if (!gesture || gesture.pointer !== e.pointerId) return;
    const { item, dragging } = gesture;
    gesture = null;
    item.classList.remove("dragging");
    target?.classList.remove("drop-target");
    target = null;
    if (!dragging) return;
    suppressClick = true;
    const slot = hit(e);
    if (e.type === "pointerup" && slot && root.contains(slot)) drop(item, slot);
  }
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"])
    root.addEventListener(event, finish);
  root.addEventListener(
    "click",
    (e) => {
      if (!suppressClick || e.detail === 0) return;
      suppressClick = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    },
    true,
  );
}

export function movePreset(all, id, index) {
  const from = all.findIndex((p) => p.id === id);
  if (from < 0 || from === index) return;
  const [p] = all.splice(from, 1);
  all.splice(Math.min(Math.max(index, 0), all.length), 0, p);
}
