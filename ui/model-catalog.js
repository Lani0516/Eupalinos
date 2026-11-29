import { call } from "./common.js";

const cache = new Map();
export function catalog(
  provider,
  settings,
  { refresh = false, root = null, model = null } = {},
) {
  if (provider !== "codex" && provider !== "claude") return Promise.resolve([]);
  // Claude includes an explicitly requested older model in its initialize reply.
  const selected = provider === "claude" ? model || null : null;
  const key = JSON.stringify([provider, settings[provider], root, selected]);
  const entry = cache.get(key);
  if (entry && !refresh && Date.now() < entry.expires) return entry.pending;
  const pending = call("model_catalog", {
    provider,
    root,
    model: selected,
  }).catch((error) => {
    if (cache.get(key)?.pending === pending) cache.delete(key);
    throw error;
  });
  cache.set(key, { pending, expires: Date.now() + 60000 });
  return pending;
}
export const modelInfo = (items, model) =>
  items.find((m) => m.id === model || m.aliases.includes(model));
export const validModelId = (s) =>
  !!s &&
  !/^[-]|[\s\x00-\x1f\x7f]/u.test(s) &&
  new TextEncoder().encode(s).length <= 256;
