import { icon, toast } from "./common.js";
import { L } from "./locale.js";
export const grip = () =>
  `<i class="model-grip" aria-hidden="true">${icon("GripVertical", 14)}</i>`;

// Pointer capture works in WKWebView and leaves file drops to the composer.
export function bindModelDrag(root, source, destination, scroller, drop) {
  let gesture,
    target,
    preview,
    edge,
    frame,
    abort,
    observer,
    suppressClick = false;
  const items = () =>
    [...root.querySelectorAll(destination)].filter(
      (n) => !n.classList.contains("model-drag-preview"),
    );
  const hit = (point) =>
    document.elementFromPoint(point.x, point.y)?.closest(destination);
  const status = document.createElement("span");
  status.className = "sr-only";
  status.setAttribute("aria-live", "polite");
  status.setAttribute("role", "status");
  root.append(status);
  function announce(text) {
    if (!status.isConnected) root.append(status);
    status.textContent = text;
  }
  function locate() {
    const candidate = hit(gesture);
    const next =
      candidate && root.contains(candidate) && candidate !== gesture.item
        ? candidate
        : null;
    target?.classList.remove("drop-target");
    target?.removeAttribute("data-drop-edge");
    target = next;
    if (!target) return;
    const b = target.getBoundingClientRect();
    const grid = target.classList.contains("preset-slot");
    const coordinate = grid ? gesture.x : gesture.y;
    const center = grid ? b.left + b.width / 2 : b.top + b.height / 2;
    const from = items().indexOf(gesture.item),
      to = items().indexOf(target);
    edge =
      Math.abs(coordinate - center) <= 4
        ? from >= 0 && from < to
          ? "after"
          : "before"
        : coordinate < center
          ? "before"
          : "after";
    target.classList.add("drop-target");
    target.dataset.dropEdge = edge;
    target.dataset.dropAxis = grid ? "x" : "y";
  }
  function tick() {
    if (!gesture?.dragging) return;
    const scroll = scroller();
    if (scroll) {
      const r = scroll.getBoundingClientRect();
      if (gesture.x >= r.left && gesture.x <= r.right) {
        const delta =
          gesture.y < r.top + 32
            ? -Math.min(12, (r.top + 32 - gesture.y) / 3)
            : gesture.y > r.bottom - 32
              ? Math.min(12, (gesture.y - r.bottom + 32) / 3)
              : 0;
        if (delta) {
          scroll.scrollTop += delta;
          locate();
        }
      }
    }
    frame = requestAnimationFrame(tick);
  }
  function lift() {
    const item = gesture.item,
      r = item.getBoundingClientRect();
    gesture.dragging = true;
    gesture.dx = gesture.startX - r.left;
    gesture.dy = gesture.startY - r.top;
    preview = item.cloneNode(true);
    for (const node of [preview, ...preview.querySelectorAll("*")]) {
      node.removeAttribute("id");
      for (const key of Object.keys(node.dataset)) delete node.dataset[key];
      node.removeAttribute("autofocus");
      node.tabIndex = -1;
    }
    preview.classList.add("model-drag-preview");
    preview.setAttribute("aria-hidden", "true");
    preview.style.width = r.width + "px";
    preview.style.height = r.height + "px";
    preview.style.minHeight = r.height + "px";
    (root.closest("dialog") || document.body).append(preview);
    item.classList.add("model-drag-source");
    root.dataset.reordering = "true";
    document.documentElement.classList.add("model-drag-active");
    item.focus({ preventScroll: true });
    announce(
      L("Moving model. Escape to cancel.", "正在移動模型，按 Escape 取消。"),
    );
    abort = new AbortController();
    window.addEventListener("blur", cancel, { signal: abort.signal });
    window.addEventListener("resize", cancel, { signal: abort.signal });
    observer = new MutationObserver(() => {
      if (!item.isConnected || !root.isConnected) cancel();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    tick();
  }
  function cleanup() {
    cancelAnimationFrame(frame);
    abort?.abort();
    observer?.disconnect();
    preview?.remove();
    preview = null;
    target?.classList.remove("drop-target");
    target?.removeAttribute("data-drop-edge");
    target?.removeAttribute("data-drop-axis");
    const item = gesture?.item,
      pointer = gesture?.pointer;
    item?.classList.remove("model-drag-source");
    gesture = null;
    target = null;
    delete root.dataset.reordering;
    document.documentElement.classList.remove("model-drag-active");
    if (item?.hasPointerCapture(pointer)) item.releasePointerCapture(pointer);
  }
  function cancel() {
    if (!gesture) return;
    const dragging = gesture.dragging;
    suppressClick = dragging;
    cleanup();
    if (dragging) announce(L("Move cancelled.", "已取消移動。"));
  }
  async function commit(item, slot, placement) {
    if (!slot || item === slot) return;
    const identity = ["data-preset", "data-preset-id", "data-add-model"].find(
      (key) => item.hasAttribute(key),
    );
    const value = identity && item.getAttribute(identity);
    root.dataset.sorting = "true";
    try {
      await drop(item, slot, placement);
      const current =
        identity && root.querySelector(`[${identity}="${CSS.escape(value)}"]`);
      current?.focus({ preventScroll: true });
      announce(L("Model order updated.", "已更新模型順序。"));
    } catch (e) {
      toast(e);
    } finally {
      delete root.dataset.sorting;
    }
  }
  root.addEventListener("pointerdown", (e) => {
    suppressClick = false;
    const item = e.target.closest(source);
    if (
      !item ||
      item.disabled ||
      e.button !== 0 ||
      !e.isPrimary ||
      root.dataset.sorting
    )
      return;
    gesture = {
      item,
      pointer: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      x: e.clientX,
      y: e.clientY,
      dragging: false,
    };
    item.setPointerCapture(e.pointerId);
  });
  root.addEventListener("pointermove", (e) => {
    if (!gesture || gesture.pointer !== e.pointerId) return;
    gesture.x = e.clientX;
    gesture.y = e.clientY;
    if (!gesture.dragging) {
      if (
        Math.hypot(gesture.x - gesture.startX, gesture.y - gesture.startY) < 5
      )
        return;
      lift();
    }
    e.preventDefault();
    preview.style.left = gesture.x - gesture.dx + "px";
    preview.style.top = gesture.y - gesture.dy + "px";
    locate();
  });
  root.addEventListener("pointerup", (e) => {
    if (!gesture || gesture.pointer !== e.pointerId) return;
    const { item, dragging } = gesture;
    if (dragging) {
      gesture.x = e.clientX;
      gesture.y = e.clientY;
      locate();
    }
    const slot = target,
      placement = edge;
    suppressClick = dragging;
    cleanup();
    if (dragging) commit(item, slot, placement);
  });
  root.addEventListener("pointercancel", cancel);
  root.addEventListener("lostpointercapture", cancel);
  root.addEventListener("dragstart", (e) => {
    if (e.target.closest(source)) e.preventDefault();
  });
  root.addEventListener(
    "keydown",
    (e) => {
      if (gesture?.dragging && e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        return cancel();
      }
      if (
        !e.altKey ||
        e.metaKey ||
        e.ctrlKey ||
        !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)
      )
        return;
      const item = e.target.closest(source),
        all = items();
      const from = all.indexOf(item),
        before = ["ArrowUp", "ArrowLeft"].includes(e.key);
      const slot = all[from + (before ? -1 : 1)];
      if (from < 0 || !slot || !slot.matches(source)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!root.dataset.sorting)
        commit(item, slot, before ? "before" : "after");
    },
    true,
  );
  root.addEventListener(
    "click",
    (e) => {
      if ((!suppressClick || e.detail === 0) && !root.dataset.sorting) return;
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
