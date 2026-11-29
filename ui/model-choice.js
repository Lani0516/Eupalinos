import { agentLogo, esc, icon, providers, toast } from "./common.js";
import { L, t } from "./locale.js";

export function defaultsFor(settings, provider) {
  return {
    model: settings["model_" + provider] ?? settings.model ?? "",
    effort: provider === "codex" ? settings.effort || "" : "",
  };
}
export function runOptions(settings, provider, selection = {}) {
  const defaults = defaultsFor(settings, provider);
  return {
    model: selection.model ?? defaults.model,
    effort: provider === "codex" ? (selection.effort ?? defaults.effort) : "",
    fast: provider === "codex" && !!selection.fast,
  };
}
export function effortName(value) {
  const names = {
    minimal: ["Minimal", "最低"],
    none: ["None", "無"],
    low: ["Low", "低"],
    medium: ["Medium", "中"],
    high: ["High", "高"],
    xhigh: ["Extra high", "極高"],
    max: ["Max", "最高"],
    ultra: ["Ultra", "Ultra"],
  };
  return names[value] ? L(...names[value]) : t("CLI default");
}
export function modelCaption(settings, provider, selection) {
  const { model, effort, fast } = runOptions(settings, provider, selection);
  const label = model || providers[provider] || provider;
  return `${agentLogo(provider)}<span class="model-name" title="${esc(label)}">${esc(label)}</span>${effort ? `<small>${esc(effortName(effort))}</small>` : ""}${fast ? icon("Zap", 13) : ""}${icon("ChevronDown", 12)}`;
}

export function modelField(settings, provider) {
  return `<input type="hidden" name="provider" value="${esc(provider)}"><button type="button" class="workspace-select model-control" aria-label="${L("Choose agent and model", "選擇代理與模型")}" aria-haspopup="dialog" aria-expanded="false">${modelCaption(settings, provider)}</button>`;
}
export function bindModelField(form, { settings, chats }) {
  const field = form.elements.provider;
  const trigger = form.querySelector(".model-control");
  let options = {};
  const updateOutline = () =>
    (form.dataset.ultra =
      runOptions(settings, field.value, options).effort === "ultra");
  updateOutline();
  trigger.onclick = async () => {
    const module = await import("./model-picker.js").catch(toast);
    if (!module) return;
    if (!form.isConnected || !form.closest("dialog")?.open) return;
    module.openModelPicker({
      trigger,
      settings,
      chats,
      provider: field.value,
      selection: options,
      allowProvider: true,
      returnToDraft: () => form.elements.draft?.focus(),
      change(provider, next) {
        field.value = provider;
        options = next;
        updateOutline();
        trigger.innerHTML = modelCaption(settings, provider, options);
      },
    });
  };
  return () => options;
}
