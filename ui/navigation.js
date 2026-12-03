import { $, button, esc, icon, row } from "./common.js";
import { L, t } from "./locale.js";
import { identity, machineName, portrait, repoPortrait } from "./identity.js";
let collapsed = new Set(
    JSON.parse(localStorage.getItem("collapsed-repositories") || "[]"),
  ),
  dragId = null,
  showHidden = false,
  drawnProjects;
const projects = $("#workspace-projects");
projects.inert = collapsed.has("my-workspaces");

export function hiddenRepositories(s) {
  return new Set(
    (s.repoPrefs || [])
      .filter((p) => p.key === "sidebar_hidden" && p.value === "on")
      .map((p) => p.repo),
  );
}

export function toggleHiddenRepositories() {
  showHidden = !showHidden;
}

export const hiddenProjectsLabel = () =>
  t(showHidden ? "Hide hidden projects" : "Show hidden projects");

function updateDisclosure(button) {
  const panel = document.getElementById(button.getAttribute("aria-controls"));
  panel.inert = collapsed.has(button.dataset.id);
  button.setAttribute("aria-expanded", !panel.inert);
}

export function toggleGroup(id) {
  if (collapsed.has(id)) collapsed.delete(id);
  else collapsed.add(id);
  localStorage.setItem(
    "collapsed-repositories",
    JSON.stringify([...collapsed]),
  );
  const toggle = document.getElementById("disclosure-" + id);
  if (toggle) updateDisclosure(toggle);
}
export function showProject(group) {
  for (const id of ["my-workspaces", group])
    if (collapsed.has(id)) toggleGroup(id);
}
export function syncHint(local) {
  return local
    ? L(
        "Local changes or unpublished work · Close workspace",
        "有本機修改或尚未推送的工作 · 關閉工作區",
      )
    : L("Close workspace", "關閉工作區");
}
// Background status updates should leave focused toolbar controls mounted.
const toolbarMarkup = new Map();
function drawToolbar(selector, html) {
  if (toolbarMarkup.get(selector) === html) return;
  const bar = $(selector);
  const focused =
    bar.contains(document.activeElement) &&
    document.activeElement.dataset.action;
  bar.innerHTML = html;
  toolbarMarkup.set(selector, html);
  if (focused)
    bar
      .querySelector(`[data-action="${CSS.escape(focused)}"]`)
      ?.focus({ preventScroll: true });
}
export function drawSidebar(s, back, forward, saveOrder) {
  drawToolbar(
    "#chrome",
    button(
      "left",
      "PanelLeft",
      t("Toggle sidebar"),
      'aria-controls="sidebar" aria-expanded="true"',
    ) +
      `<span>${button("back", "ArrowLeft", L("Go back", "上一步"), back ? "" : "disabled")}${button("forward", "ArrowRight", L("Go forward", "下一步"), forward ? "" : "disabled")}</span>`,
  );
  drawToolbar(
    "#brand",
    `<button class="machine" data-action="machine" aria-haspopup="menu" aria-expanded="false">${portrait(identity().profile?.avatar, machineName(), "Monitor")}<b>${esc(machineName())}</b>${icon("ChevronDown", 13)}</button><button type="button" data-action="search" class="sidebar-search" aria-haspopup="dialog" aria-keyshortcuts="Meta+K">${icon("Search", 15)}<span>${t("Search")}</span><kbd>⌘ K</kbd></button>`,
  );
  drawToolbar(
    "#nav",
    row(
      "home",
      "House",
      t("Home"),
      "",
      s.screen === "home" && !s.archive ? 'aria-current="page"' : "",
    ) + row("create", "Plus", t("New workspace"), "<kbd>⌘N</kbd>"),
  );
  let order = [];
  try {
    order = JSON.parse(s.settings.space_order || "[]");
  } catch {}
  const items = s.spaces.filter((w) => !w.archived);
  if (s.settings.manual_order === "on")
    items.sort(
      (a, b) =>
        (order.includes(a.id) ? order.indexOf(a.id) : Infinity) -
        (order.includes(b.id) ? order.indexOf(b.id) : Infinity),
    );
  const item = (w, checkout) => {
    const roots = s.roots.filter((r) => r.space === w.id).map((r) => r.id);
    const live = s.chats.some(
      (c) => roots.includes(c.root) && s.active.includes(c.id),
    );
    const selected =
      s.space?.id === w.id && (!checkout || s.root?.id === checkout.id);
    const open = `<button type="button" class="space-row ${selected ? "selected" : ""}" data-action="space" data-id="${esc(w.id)}" data-root="${esc(checkout?.id)}" ${selected ? 'aria-current="page"' : ""} draggable="${s.settings.manual_order === "on"}" title="${esc(w.name)}"><i class="space-dots ${live ? "working" : ""}"></i><span>${esc(w.name)}</span></button>`;
    const local = s.syncSignals[w.id] === true,
      hint = syncHint(local);
    const close = s.roots.some((r) => r.space === w.id && r.kind === "local")
      ? `<button class="space-close" type="button" data-action="workspace-close" data-id="${esc(w.id)}" data-local="${local}" title="${esc(hint)}" aria-label="${esc(w.name + " · " + hint)}"><i aria-hidden="true"></i>${icon("Archive", 14)}</button>`
      : "";
    return `<div class="space-entry" data-context="workspace" id="sidebar-workspace-${esc(checkout?.id || w.id)}">${open}${close}</div>`;
  };
  const heading = (label) => `<div class="group-title">${esc(label)}</div>`;
  const hidden = hiddenRepositories(s);
  if (!hidden.size) showHidden = false;
  const section = (id, title, mark, rows, isRepo = false) => {
    const ref = esc(id);
    const controls = isRepo ? `data-repo="${ref}"` : "";
    return `<div class="repo-group" data-group="${ref}">
      <div class="repo-bar sidebar-heading" id="project-row-${ref}" ${isRepo ? 'data-context="project"' : ""} ${controls}>
        <button type="button" class="repo-toggle" id="disclosure-${ref}" data-action="repo-toggle" data-id="${ref}" aria-controls="checkout-list-${ref}" title="${esc(title)}">
          <span class="repo-indicator">${mark}${icon("ChevronRight", 14)}</span>
          <span class="repo-name">${esc(title)}</span>${hidden.has(id) ? icon("EyeOff", 13) : ""}<small>${rows.length || ""}</small>
        </button>
        ${isRepo ? button("project-menu", "Ellipsis", "Project options", `${controls} aria-haspopup="menu"`) + button("create", "Plus", "Create workspace", controls) : ""}
      </div>
      <div class="repo-workspaces" id="checkout-list-${ref}"><div>${rows.map((w) => item(w, isRepo ? s.roots.find((r) => r.repo === id && r.space === w.id) : undefined)).join("")}</div></div>
    </div>`;
  };
  const pinned = items.filter((w) => w.pinned);
  let html = pinned.length
    ? heading(t("Pinned")) + pinned.map((w) => item(w)).join("")
    : "";
  for (const repo of s.repos) {
    if (hidden.has(repo.id) && !showHidden) continue;
    const ids = new Set(
      s.roots.filter((r) => r.repo === repo.id).map((r) => r.space),
    );
    html += section(
      repo.id,
      repo.name,
      repoPortrait(repo, s.repoPrefs),
      items.filter((w) => ids.has(w.id) && !w.section && !w.pinned),
      true,
    );
  }
  for (const title of new Set(
    items.filter((w) => w.section && !w.pinned).map((w) => w.section),
  ))
    html +=
      heading(title) +
      items
        .filter((w) => w.section === title && !w.pinned)
        .map((w) => item(w))
        .join("");
  const remote = items.filter(
    (w) =>
      s.roots.some((r) => r.space === w.id && r.kind === "ssh") &&
      !w.section &&
      !w.pinned,
  );
  if (remote.length)
    html += section("ssh", t("Remote projects"), icon("Unplug"), remote);
  if (!s.repos.length && !items.length)
    html += `<p class="empty-projects">${L("No projects yet", "尚無專案")}</p>`;
  if (hidden.size)
    html += `<button type="button" class="hidden-projects" data-action="toggle-hidden-projects" aria-pressed="${showHidden}">${hiddenProjectsLabel()}</button>`;
  const list = $("#workspaces");
  const workspaceHeading = $(".workspace-heading");
  const headingText = t("My workspaces");
  if (workspaceHeading.dataset.label !== headingText) {
    workspaceHeading.dataset.label = headingText;
    workspaceHeading.innerHTML = `<button type="button" class="workspace-disclosure" id="disclosure-my-workspaces" data-action="repo-toggle" data-id="my-workspaces" aria-controls="workspace-projects"><span>${esc(headingText)}</span>${icon("ChevronDown", 14)}</button>${button("workspace-list-menu", "Ellipsis", "Workspace list options", 'aria-haspopup="menu"')}`;
    updateDisclosure(workspaceHeading.firstElementChild);
  }
  const focused = projects.contains(document.activeElement)
    ? document.activeElement
    : null;
  const group = focused?.closest(".repo-group")?.dataset.group;
  if (html !== drawnProjects) {
    projects.firstElementChild.innerHTML = html;
    drawnProjects = html;
    projects.querySelectorAll(".repo-toggle").forEach(updateDisclosure);
    if (focused) {
      const matches = [
        ...projects.querySelectorAll("button[data-action]"),
      ].filter(
        (b) =>
          b.dataset.action === focused.dataset.action &&
          b.dataset.id === focused.dataset.id &&
          b.dataset.repo === focused.dataset.repo &&
          !b.closest("[inert]"),
      );
      const fallback =
        projects.querySelector(".hidden-projects") ||
        workspaceHeading.firstElementChild;
      (
        matches.find(
          (b) => b.closest(".repo-group")?.dataset.group === group,
        ) ||
        matches[0] ||
        fallback
      ).focus({ preventScroll: true });
    }
  }
  list.ondragstart = (e) => {
    dragId = e.target.closest('[draggable="true"]')?.dataset.id;
    if (dragId) e.dataTransfer.setData("text/plain", dragId);
  };
  list.ondragover = (e) => {
    if (dragId) e.preventDefault();
  };
  list.ondragend = () => {
    dragId = null;
  };
  list.ondrop = (e) => {
    e.preventDefault();
    const to = e.target.closest("[data-action=space]")?.dataset.id;
    if (!dragId || !to || to === dragId) return;
    const remaining = items.map((w) => w.id).filter((x) => x !== dragId);
    remaining.splice(remaining.indexOf(to), 0, dragId);
    dragId = null;
    saveOrder(JSON.stringify(remaining));
  };
  drawToolbar(
    "#sidefoot",
    `<span class="device-loc" title="${esc(s.root?.host || t("Local"))}">${s.root?.kind === "ssh" ? "SSH · " + esc(s.root.host) : t("Local")}</span>${button("archive", "Archive", t("Archive"), s.screen === "home" && s.archive ? 'aria-current="page"' : "")}${button("help", "CircleHelp", t("Help & shortcuts"))}${button("usage-page", "Activity", t("Usage"))}${button("preferences", "Settings2", t("Settings"))}`,
  );
}
