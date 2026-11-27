const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let preference = "off";

function applyMotion() {
  const root = document.documentElement;
  const enabled = preference !== "off" && !reducedMotion.matches;
  const mode = enabled ? "on" : "off";
  if (root.dataset.motion === mode) return;
  root.dataset.motion = mode;
  if (!enabled)
    for (const animation of document.getAnimations())
      if (animation.id === "pane-enter") animation.cancel();
}
reducedMotion.addEventListener("change", applyMotion);

export function setMotion(value = "system") {
  preference = value;
  applyMotion();
}

export function animatePaneIn(pane, from = "translateY(5px)") {
  if (document.documentElement.dataset.motion !== "on") return;
  pane
    .getAnimations()
    .find((a) => a.id === "pane-enter")
    ?.cancel();
  pane.animate(
    [
      { opacity: 0.55, transform: from },
      { opacity: 1, transform: "none" },
    ],
    { id: "pane-enter", duration: 170, easing: "cubic-bezier(.2,.75,.25,1)" },
  );
}
