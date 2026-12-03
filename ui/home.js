import { esc, icon, logo } from "./common.js";
import { L, t } from "./locale.js";

function timeAgo(ts) {
  const minutes = Math.max(0, Math.floor((Date.now() / 1000 - ts) / 60));
  if (!minutes) return L("now", "剛剛");
  if (minutes < 60) return L(`${minutes}m`, `${minutes} 分鐘前`);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return L(`${hours}h`, `${hours} 小時前`);
  const days = Math.floor(hours / 24);
  return L(`${days}d`, `${days} 天前`);
}

function source(location, glyph, title, detail) {
  return `<button type="button" data-action="add-project" data-location="${location}"><span class="source-icon">${icon(glyph, 21)}</span><span><strong>${title}</strong><small>${detail}</small></span>${icon("ChevronRight", 15)}</button>`;
}

function workspaceRow(w, root, repo) {
  const remote = root?.kind === "ssh";
  const detail = (remote ? [root.host, root.path] : [repo?.name, root?.branch])
    .filter(Boolean)
    .join(" · ");
  const id = esc(w.id);
  return `<button type="button" class="home-row" id="home-workspace-${id}" data-context="workspace" data-action="space" data-id="${id}" title="${esc(w.name)}">
    <span class="home-glyph">${icon(remote ? "SquareTerminal" : "GitBranch", 18)}</span>
    <span class="home-item"><strong>${esc(w.name)}</strong><small title="${esc(detail)}">${esc(detail)}</small></span>
    <small class="home-date" title="${esc(new Date(w.created * 1000).toLocaleString(document.documentElement.lang))}">${timeAgo(w.created)}</small>${icon("ChevronRight", 14)}
  </button>`;
}

function repositoryList(repos) {
  if (!repos.length) return "";
  const rows = repos
    .map(
      (
        repo,
      ) => `<button type="button" class="home-row home-repo" data-action="create" data-repo="${esc(repo.id)}" title="${esc(t("New workspace") + " · " + repo.path)}">
    ${icon("FolderGit2", 18)}<span class="home-item"><strong>${esc(repo.name)}</strong><small class="repo-path"><bdi>${esc(repo.path)}</bdi></small></span>${icon("Plus", 15)}
  </button>`,
    )
    .join("");
  return `<section class="home-section"><header><h2>${t("Repositories")}</h2><button class="home-add" data-action="add-project">${icon("FolderPlus", 15)}${t("Add project")}</button></header>${rows}</section>`;
}

export function renderHome(view, s) {
  const spaces = s.spaces.filter((w) => Boolean(w.archived) === s.archive);
  const title = t(
    s.archive
      ? "Archived workspaces"
      : spaces.length || s.repos.length
        ? "Workspaces"
        : "Welcome to Eupalinos",
  );
  const create =
    !s.archive && (spaces.length || s.repos.length)
      ? `<button class="primary" data-action="create">${icon("Plus", 16)}${t("New workspace")}</button>`
      : "";
  const sources = `<div class="home-sources">${source("local", "FolderOpen", L("Open a local repository", "開啟本機儲存庫"), L("Create a branch and work with an agent on this Mac.", "在這台 Mac 建立分支，開始與代理協作。"))}${source("remote", "SquareTerminal", t("Connect via SSH"), L("Browse remote files and open a terminal on the host.", "瀏覽遠端檔案，並在主機上開啟終端機。"))}</div>`;
  let main;
  if (spaces.length) {
    const repos = new Map(s.repos.map((r) => [r.id, r]));
    const roots = new Map();
    for (const r of s.roots) if (!roots.has(r.space)) roots.set(r.space, r);
    main = `<section class="home-section">${s.archive ? "" : `<header><h2>${t("Recent workspaces")}</h2></header>`}${spaces
      .map((w) => {
        const root = roots.get(w.id);
        return workspaceRow(w, root, repos.get(root?.repo));
      })
      .join("")}</section>`;
  } else if (s.archive) {
    main = `<div class="home-archive-empty">${icon("Archive", 26)}<p>${t("No archived workspaces.")}</p><button class="secondary" data-action="home">${t("Home")}</button></div>`;
  } else {
    main = `<section class="home-section"><header><h2>${L("Open a project", "開啟專案")}</h2></header>${sources}</section>`;
  }
  view.innerHTML = `<div class="page home-page"><header class="home-heading"><div>${logo()}<h1>${title}</h1></div>${create}</header><div class="home-columns">${main}${s.archive ? "" : repositoryList(s.repos)}</div></div>`;
}
