import { call, esc, icon } from "./common.js";
import { L } from "./locale.js";
let snapshot = { status: "checking", repos: {}, profile: null },
  inFlight = null,
  last = 0;
const listeners = new Set();
export const identity = () => snapshot;
export function observeIdentity(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function refreshIdentity(force = false) {
  if (inFlight) return inFlight;
  if (!force && Date.now() - last < 300000) return Promise.resolve(snapshot);
  inFlight = call("github_status")
    .then(async (v) => {
      const people = [v.profile, ...Object.values(v.repos || {})].filter(
        Boolean,
      );
      const urls = [...new Set(people.map((p) => p.avatar).filter(Boolean))];
      const downloaded = new Map();
      for (let i = 0; i < urls.length; i += 4) {
        await Promise.all(
          urls
            .slice(i, i + 4)
            .map(async (url) =>
              downloaded.set(
                url,
                await call("github_avatar", { url }).catch(() => null),
              ),
            ),
        );
      }
      for (const p of people) p.avatar = downloaded.get(p.avatar) || null;
      snapshot = v;
      last = Date.now();
      return v;
    })
    .catch(() => {
      snapshot = { ...snapshot, status: "offline" };
      return snapshot;
    })
    .finally(() => {
      inFlight = null;
      for (const fn of listeners) fn(snapshot);
    });
  return inFlight;
}
export function portrait(url, alt, fallback = "FolderGit2") {
  const ok =
    typeof url === "string" &&
    /^data:image\/(png|jpeg|gif|webp);base64,/.test(url);
  return `<span class="portrait" title="${esc(alt || "")}">${icon(fallback, 15)}${ok ? `<img referrerpolicy="no-referrer" alt="" loading="lazy" src="${esc(url)}" />` : ""}</span>`;
}
document.addEventListener(
  "error",
  (e) => {
    if (e.target.matches?.(".portrait img")) e.target.hidden = true;
  },
  true,
);
export function machineName() {
  const p = snapshot.profile;
  return p?.name || p?.login
    ? `${p.name || p.login}${L("’s Mac", " 的 Mac")}`
    : snapshot.machine || L("My Mac", "我的 Mac");
}
export function repoPortrait(repo, prefs = []) {
  const style = prefs.find(
    (p) => p.repo === repo.id && p.key === "icon",
  )?.value;
  return portrait(
    style === "folder" ? null : snapshot.repos?.[repo.id]?.avatar,
    repo.name,
  );
}
