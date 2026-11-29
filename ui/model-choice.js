import { agentLogo, call, esc, icon, providers, toast } from "./common.js";
import { L, t } from "./locale.js";

export function presets(settings) {
  if (!settings.model_presets) return [];
  try {
    const rows = JSON.parse(settings.model_presets);
    return rows.filter(
      (r) => r?.id && r.model && Object.hasOwn(providers, r.provider),
    );
  } catch {
    return [];
  }
}
let write = Promise.resolve();
export function updatePresets(state, transform) {
  write = write
    .catch(() => {})
    .then(async () => {
      const all = presets(state.settings);
      transform(all);
      const value = JSON.stringify(all);
      await call("setting", { key: "model_presets", value });
      state.settings.model_presets = value;
    });
  return write;
}
export function optionsFor(settings, provider, choice = {}) {
  return {
    model:
      choice.model ?? settings["model_" + provider] ?? settings.model ?? "",
    effort:
      choice.effort ?? (provider === "codex" ? settings.effort || "" : ""),
    speed: choice.speed ?? (choice.fast ? "fast" : ""),
  };
}
export function newChoice(settings, fallback) {
  const first = presets(settings)[0];
  const provider = first?.provider || fallback || settings.provider || "codex";
  return { provider, ...optionsFor(settings, provider, first ?? {}) };
}
export function effortName(level) {
  const names = {
    none: ["None", "無"],
    minimal: ["Minimal", "最低"],
    low: ["Low", "低"],
    medium: ["Medium", "中"],
    high: ["High", "高"],
    xhigh: ["Extra high", "極高"],
    max: ["Max", "最高"],
    ultra: ["Ultra", "Ultra"],
  };
  return names[level] ? L(...names[level]) : t("CLI default");
}
export function speedName(speed) {
  return (
    { standard: L("Standard", "標準"), fast: "Fast", ultrafast: "Ultrafast" }[
      speed
    ] || t("CLI default")
  );
}
export function titleFor(model, provider) {
  if (!model) return providers[provider] || provider;
  if (/^gpt-[\d.]+-[\w]+$/.test(model)) {
    const [, version, family] = model.split("-");
    return `GPT-${version} ${family[0].toUpperCase() + family.slice(1)}`;
  }
  const claude = /^claude-(\w+)-(\d+)(?:-(\d+))?$/.exec(model);
  return claude
    ? `${claude[1][0].toUpperCase() + claude[1].slice(1)} ${claude[2]}${claude[3] ? "." + claude[3] : ""}`
    : model;
}
export function optionSummary({ effort, speed }) {
  return [effort && effortName(effort), speed && speedName(speed)]
    .filter(Boolean)
    .join(" · ");
}
export function modelCaption({ provider, model, effort, speed }) {
  return `${agentLogo(provider)}<span class="model-name" title="${esc(model || providers[provider])}">${esc(titleFor(model, provider))}</span>${effort ? `<small>${esc(effortName(effort))}</small>` : ""}${speed ? `<small class="model-speed">${speed !== "standard" ? icon("Zap", 12) : ""}${speedName(speed)}</small>` : ""}${icon("ChevronDown", 12)}`;
}
export function modelField(choice) {
  return `<input type="hidden" name="provider" value="${esc(choice.provider)}"><button type="button" class="workspace-select model-control" aria-haspopup="dialog" aria-expanded="false" aria-label="${L("Choose agent and model", "選擇代理與模型")}">${modelCaption(choice)}</button>`;
}
export function bindModelField(form, initial, state, manage) {
  let current = initial;
  const trigger = form.querySelector(".model-control");
  trigger.onclick = async () => {
    try {
      const { openModelPicker } = await import("./model-picker.js");
      if (!form.closest("dialog")?.open) return;
      openModelPicker({
        anchor: () =>
          form.isConnected && form.closest("dialog")?.open && trigger,
        state,
        choice: current,
        allowProvider: true,
        manage,
        change(next) {
          current = next;
          form.elements.provider.value = next.provider;
          trigger.innerHTML = modelCaption(next);
        },
        returnFocus: () => form.elements.draft || trigger,
      });
    } catch (e) {
      toast(e);
    }
  };
  return () => current;
}
