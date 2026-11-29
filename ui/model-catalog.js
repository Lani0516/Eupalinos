import { L } from "./locale.js";

export const hasCatalog = (provider) =>
  provider === "codex" || provider === "claude";
export const modelInfo = (items, id) =>
  items.find((m) => m.id === id || m.aliases.includes(id));
export async function catalog(provider, settings, options) {
  if (!hasCatalog(provider)) return [];
  const { fetchCatalog } = await import("./agent-catalog.js");
  return fetchCatalog(provider, settings, options);
}
export const validModelId = (s) =>
  !!s &&
  !/^[-]|[\s\x00-\x1f\x7f]/u.test(s) &&
  new TextEncoder().encode(s).length <= 256;

export function chooseModel(previous, model) {
  return {
    ...previous,
    model: model.id,
    effort: model.efforts.includes(previous.effort)
      ? previous.effort
      : model.defaultEffort,
    speed: model.speeds.includes(previous.speed) ? previous.speed : "standard",
  };
}
export function resolveChoice(choice, items) {
  const model = choice.model
    ? modelInfo(items, choice.model)
    : items.find((m) => m.recommended) || items[0];
  if (!model)
    throw Error(
      L(
        `Model ${choice.model} is unavailable. Choose a model from the catalog.`,
        `模型「${choice.model}」目前無法使用，請從清單重新選擇。`,
      ),
    );
  if (choice.effort && !model.efforts.includes(choice.effort))
    throw Error(
      L(
        `${model.label} does not offer ${choice.effort} effort.`,
        `${model.label} 目前不支援 ${choice.effort} 推理強度，請重新選擇。`,
      ),
    );
  if (choice.speed && !model.speeds.includes(choice.speed))
    throw Error(
      L(
        `${model.label} does not offer ${choice.speed} speed.`,
        `${model.label} 目前不支援 ${choice.speed} 速度，請重新選擇。`,
      ),
    );
  return chooseModel(choice, model);
}
export async function liveChoice(settings, choice, root) {
  if (!hasCatalog(choice.provider)) return choice;
  return resolveChoice(
    choice,
    await catalog(choice.provider, settings, { root }),
  );
}
