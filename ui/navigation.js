import { $, button, esc, icon, row } from "./common.js";
import { L, t } from "./locale.js";
import { identity, machineName, portrait, repoPortrait } from "./identity.js";
let collapsed = new Set(
    JSON.parse(localStorage.getItem("collapsed-repositories") || "[]"),
  ),
  dragId = null;
const projects = $("#workspace-projects");
projects.inert = collapsed.has("my-workspaces");

export function toggleGroup(id) {
  if (collapsed.has(id)) collapsed.delete(id);
  else collapsed.add(id);
  localStorage.setItem(
    "collapsed-repositories",
    JSON.stringify([...collapsed]),
  );
  if (id === "my-workspaces") {
    projects.inert = collapsed.has(id);
    $(".workspace-disclosure").setAttribute("aria-expanded", !projects.inert);
  }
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
export function drawSidebar(s, back, forward, saveOrder) {
  $("#chrome").innerHTML =
    button(
      "left",
      "PanelLeft",
      t("Toggle sidebar"),
      'aria-controls="sidebar" aria-expanded="true"',
    ) +
    `<span>${button("back", "ArrowLeft", L("Go back", "上一步"), back ? "" : "disabled")}${button("forward", "ArrowRight", L("Go forward", "下一步"), forward ? "" : "disabled")}</span>`;
  $("#brand").innerHTML =
    `<button class="machine" data-action="machine">${portrait(identity().profile?.avatar, machineName(), "Monitor")}<b>${esc(machineName())}</b>${icon("ChevronDown", 13)}</button><span class="machine-tools">${button("search", "Search", t("Search"))}</span>`;
  $("#nav").innerHTML =
    row("home", "House", t("Home")) +
    row("create", "Plus", t("New workspace"), "<kbd>⌘N</kbd>");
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
  const item = (w) => {
    const roots = s.roots.filter((r) => r.space === w.id).map((r) => r.id);
    const live = s.chats.some(
      (c) => roots.includes(c.root) && s.active.includes(c.id),
    );
    const open = `<button class="space-row ${s.space?.id === w.id ? "selected" : ""}" data-action="space" data-id="${w.id}" draggable="${s.settings.manual_order === "on"}" title="${esc(w.name)}"><i class="space-dots ${live ? "working" : ""}"></i><span>${esc(w.name)}</span></button>`;
    if (!s.roots.some((r) => r.space === w.id && r.kind === "local"))
      return open;
    const local = s.syncSignals[w.id] === true,
      hint = syncHint(local);
    return `<div class="space-entry">${open}<button class="space-close" type="button" data-action="workspace-close" data-id="${esc(w.id)}" data-local="${local}" title="${esc(hint)}" aria-label="${esc(w.name + " · " + hint)}"><i aria-hidden="true"></i>${icon("Archive", 14)}</button></div>`;
  };
  const heading = (label) => `<div class="group-title">${esc(label)}</div>`;
  const section = (id, title, mark, rows, create, attrs = "") =>
    `<div class="repo-group"><div class="repo-bar"><button class="repo-toggle" data-action="repo-toggle" data-id="${esc(id)}" aria-expanded="${!collapsed.has(id)}" title="${esc(title)}">${mark}<span>${esc(title)}</span><small>${rows.length || ""}</small></button>${create ? button(create, "Plus", L("Create workspace", "建立工作區"), attrs) : ""}</div>${collapsed.has(id) ? "" : rows.map(item).join("")}</div>`;
  const pinned = items.filter((w) => w.pinned);
  let html = pinned.length
    ? heading(t("Pinned")) + pinned.map(item).join("")
    : "";
  for (const repo of s.repos) {
    const ids = new Set(
      s.roots.filter((r) => r.repo === repo.id).map((r) => r.space),
    );
    html += section(
      repo.id,
      repo.name,
      repoPortrait(repo, s.repoPrefs),
      items.filter((w) => ids.has(w.id) && !w.section && !w.pinned),
      "create",
      `data-repo="${repo.id}"`,
    );
  }
  for (const title of new Set(
    items.filter((w) => w.section && !w.pinned).map((w) => w.section),
  ))
    html +=
      heading(title) +
      items
        .filter((w) => w.section === title && !w.pinned)
        .map(item)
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
  const list = $("#workspaces");
  $(".workspace-heading").innerHTML =
    `<button class="workspace-disclosure" data-action="repo-toggle" data-id="my-workspaces" aria-controls="workspace-projects" aria-expanded="${!projects.inert}">${icon("ChevronRight", 13)}${t("My workspaces")}</button>${button("add-project", "Plus", t("Add project"))}`;
  const focused = projects.contains(document.activeElement)
    ? document.activeElement
    : null;
  const group = focused?.closest(".repo-group")?.querySelector(".repo-toggle")
    ?.dataset.id;
  projects.firstElementChild.innerHTML = html;
  if (focused?.dataset.id) {
    const replacement = [...projects.querySelectorAll("button[data-id]")].find(
      (b) =>
        b.dataset.action === focused.dataset.action &&
        b.dataset.id === focused.dataset.id &&
        b.closest(".repo-group")?.querySelector(".repo-toggle")?.dataset.id ===
          group,
    );
    replacement?.focus({ preventScroll: true });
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
  $("#sidefoot").innerHTML =
    `<span class="device-loc">${s.root?.kind === "ssh" ? "SSH · " + esc(s.root.host) : t("Local")}</span>${button("archive", "Archive", t("Archive"))}${button("help", "CircleHelp", t("Help & shortcuts"))}${button("usage-page", "Activity", t("Usage"))}${button("preferences", "Settings2", t("Settings"))}`;
}
