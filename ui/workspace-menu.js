import { esc, icon, row } from "./common.js";
import { t } from "./locale.js";
import { hiddenProjectsLabel, hiddenRepositories } from "./navigation.js";
import { actionMenu } from "./picker.js";

const separator = '<div class="action-divider" role="separator"></div>';

export function workspaceMenu(s, anchor, space, root, options, chat) {
  if (!space) return;
  const target = `data-space="${esc(space.id)}"`;
  const checkout = `${target} data-root="${esc(root?.id)}"`;
  const roots = s.roots.filter((r) => r.space === space.id);
  const choices =
    roots.length > 1
      ? roots
          .map((r) =>
            row(
              "switch-root",
              "FolderGit2",
              s.repos.find((repo) => repo.id === r.repo)?.name || r.branch,
              r.id === root?.id ? icon("Check", 13) : "",
              `${target} data-id="${esc(r.id)}"`,
            ),
          )
          .join("") + separator
      : "";
  const locationActions = space.archived
    ? ""
    : root?.kind === "ssh"
      ? row("remote-reconnect", "Unplug", "Reconnect", "", checkout) +
        row("remote-edit", "Settings2", "Edit connection…", "", checkout)
      : root
        ? row(
            "attach-repo",
            "FolderPlus",
            "Add another repository…",
            "",
            checkout,
          ) +
          row(
            "reveal",
            "FolderOpen",
            "Reveal worktree in Finder",
            "",
            `${checkout} data-scope="workspace"`,
          ) +
          (chat ? row("checkpoints", "History", "Workspace history") : "")
        : "";
  actionMenu(
    anchor,
    space.name,
    choices +
      row("rename-space", "Pencil", "Rename workspace…", "", target) +
      (chat
        ? row(
            "rename-chat",
            "MessageSquare",
            "Rename chat…",
            "",
            `data-id="${esc(chat.id)}"`,
          )
        : "") +
      row(
        "pin",
        "Pin",
        space.pinned ? "Unpin workspace" : "Pin workspace",
        "",
        target,
      ) +
      row("section", "Layers2", "Move to section…", "", target) +
      (locationActions ? separator + locationActions : "") +
      separator +
      row(
        "archive-toggle",
        "Archive",
        space.archived ? "Restore workspace" : "Archive workspace",
        "",
        target,
      ),
    options,
  );
}

export function contextMenu(s, target, focusTarget, point) {
  const type = target.dataset.context;
  const inside = {
    project: '[data-action="project-menu"]',
    workspace: '[data-action="space"]',
    "workspace-list": '[data-action="workspace-list-menu"]',
  }[type];
  const anchorFor = (container) =>
    !inside || container?.matches(inside)
      ? container
      : container?.querySelector(inside);
  const anchor = anchorFor(target);
  const options = {
    context: true,
    point,
    focusTarget,
    resolveAnchor: () => anchorFor(document.getElementById(target.id)),
  };
  if (!anchor?.isConnected) return;

  const hidden = hiddenRepositories(s);
  if (type === "workspace-list") {
    return actionMenu(
      anchor,
      t("My workspaces"),
      row("add-project", "FolderPlus", "Add project") +
        row("archive", "Archive", "Archived workspaces") +
        (hidden.size
          ? row("toggle-hidden-projects", "EyeOff", hiddenProjectsLabel())
          : ""),
      options,
    );
  }
  if (type === "project") {
    const repo = s.repos.find((r) => r.id === target.dataset.repo);
    if (!repo) return;
    const attrs = `data-repo="${esc(repo.id)}"`;
    const showing = hidden.has(repo.id);
    const used = s.roots.some((r) => r.repo === repo.id);
    const reason = t(
      "This project has workspaces. Hide it to keep them accessible.",
    );
    const remove = `${attrs} data-danger${used ? ` disabled title="${esc(reason)}"` : ""}`;
    return actionMenu(
      anchor,
      repo.name,
      row("create", "Plus", t("Create workspace"), "", attrs) +
        row(
          "create-from",
          "GitBranch",
          "Start from a branch or tag…",
          "",
          attrs,
        ) +
        separator +
        row("project-settings", "Settings2", "Project settings", "", attrs) +
        row(
          "project-visibility",
          showing ? "Eye" : "EyeOff",
          showing ? "Show in sidebar" : "Hide from sidebar",
          "",
          attrs,
        ) +
        separator +
        row("project-remove", "Trash2", "Remove project…", "", remove),
      options,
    );
  }

  const space = s.spaces.find((w) => w.id === anchor.dataset.id);
  if (!space) return;
  const root =
    s.roots.find((r) => r.id === anchor.dataset.root) ||
    (s.space?.id === space.id
      ? s.root
      : s.roots.find((r) => r.space === space.id));
  workspaceMenu(s, anchor, space, root, options);
}
