import { agentLogo, call, esc, icon, providers, toast } from "./common.js";
import { hasCatalog, liveChoice } from "./model-catalog.js";
import { L } from "./locale.js";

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
    low: ["Low", "輕度"],
    medium: ["Medium", "中等"],
    high: ["High", "高"],
    xhigh: ["Extra high", "極高"],
    max: ["Max", "Max"],
    ultra: ["Ultra", "Ultra"],
  };
  return Object.hasOwn(names, level) ? L(...names[level]) : level || "";
}
export function speedName(speed) {
  const names = {
    standard: L("Standard", "標準"),
    fast: "Fast",
    ultrafast: "Ultrafast",
  };
  return Object.hasOwn(names, speed) ? names[speed] : speed || "";
}
export function titleFor(model, provider) {
  if (!model && hasCatalog(provider))
    return L(
      "Choose a " + providers[provider] + " model",
      "選擇 " + providers[provider] + " 模型",
    );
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
export function modelCaption(
  { provider, model, effort, speed },
  compact = false,
) {
  const fast = speed === "fast" || speed === "ultrafast";
  const speedLabel = esc(speedName(speed));
  const speedText = compact && (fast || speed === "standard") ? "" : speedLabel;
  const speedMark = fast ? icon("Zap", 12) : "";
  return [
    compact ? "" : agentLogo(provider),
    `<span class="model-name"${compact ? "" : ` title="${esc(model || providers[provider])}"`}>${esc(titleFor(model, provider))}</span>`,
    effort ? `<small>${esc(effortName(effort))}</small>` : "",
    speedMark || speedText
      ? `<small class="model-speed" title="${speedLabel}">${speedMark}${speedText}</small>`
      : "",
    icon("ChevronDown", 12),
  ].join("");
}
export function paintModelChoice(trigger, choice) {
  const surface = trigger.closest(".composer-box, form");
  const compact = surface?.matches(".composer-box");
  trigger.innerHTML = modelCaption(choice, compact);
  if (compact) {
    const detail = [
      providers[choice.provider],
      titleFor(choice.model, choice.provider),
      optionSummary(choice),
    ]
      .filter(Boolean)
      .join(" · ");
    trigger.title = detail;
    trigger.setAttribute(
      "aria-label",
      L("Model options", "模型選項") + " · " + detail,
    );
  }
  if (surface) surface.dataset.ultra = String(choice.effort === "ultra");
}
export function modelField(choice) {
  return `<input type="hidden" name="provider" value="${esc(choice.provider)}"><button type="button" class="workspace-select model-control" aria-haspopup="dialog" aria-expanded="false" aria-label="${L("Choose agent and model", "選擇代理與模型")}">${modelCaption(choice)}</button>`;
}
export function bindModelField(form, initial, state, manage, rootId) {
  let current = initial;
  const trigger = form.querySelector(".model-control");
  form.dataset.ultra = String(initial.effort === "ultra");
  if (hasCatalog(initial.provider))
    liveChoice(state.settings, initial, rootId)
      .then((next) => {
        if (form.isConnected && current === initial) {
          current = next;
          paintModelChoice(trigger, next);
        }
      })
      .catch((e) => {
        if (form.isConnected && current === initial) trigger.title = String(e);
      });
  trigger.onclick = async () => {
    try {
      const { openModelPicker } = await import("./model-picker.js");
      if (!form.closest("dialog")?.open) return;
      openModelPicker({
        anchor: () =>
          form.isConnected && form.closest("dialog")?.open && trigger,
        state,
        rootId,
        choice: current,
        allowProvider: true,
        manage,
        change(next) {
          trigger.removeAttribute("title");
          current = next;
          form.elements.provider.value = next.provider;
          paintModelChoice(trigger, next);
        },
        returnFocus: () => form.querySelector('[name="draft"]') || trigger,
      });
    } catch (e) {
      toast(e);
    }
  };
  // An empty workspace or chat can still be created while signed out. Every
  // actual turn resolves a concrete model before launching the agent.
  return () => liveChoice(state.settings, current, rootId).catch(() => current);
}
