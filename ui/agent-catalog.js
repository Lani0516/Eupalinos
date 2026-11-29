import { call } from "./common.js";
import { L } from "./locale.js";

const cache = new Map();
export function fetchCatalog(
  provider,
  settings,
  { refresh = false, root = null } = {},
) {
  const key = JSON.stringify([provider, settings[provider], root]);
  for (const [scope, cached] of cache) {
    if (cached.settled && cached.expires <= Date.now()) cache.delete(scope);
  }
  const entry = cache.get(key);
  if (entry && (!entry.settled || (!refresh && entry.expires > Date.now())))
    return entry.pending;
  const cell = { settled: false, expires: 0 };
  cell.pending = call("model_catalog", { provider, root })
    .then((items) => {
      if (!items.length)
        throw Error(
          L(
            "No models available. Check your agent sign-in and refresh.",
            "找不到可用模型，請確認代理登入狀態後重新整理。",
          ),
        );
      cell.settled = true;
      cell.expires = Date.now() + 60000;
      return items;
    })
    .catch((error) => {
      if (cache.get(key) === cell) cache.delete(key);
      throw error;
    });
  cache.set(key, cell);
  return cell.pending;
}
