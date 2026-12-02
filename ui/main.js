import { hasCatalog, liveChoice } from "./model-catalog.js";
import { installChoiceFields } from "./choice-field.js";
import { listen } from "@tauri-apps/api/event";
import {
  $,
  $$,
  esc,
  icon,
  logo,
  button,
  row,
  field,
  modal,
  call,
  toast,
  timeAgo,
  providers,
} from "./common.js";
import { paintModelChoice, optionsFor } from "./model-choice.js";
import { actionMenu } from "./picker.js";
import { L, t, language } from "./locale.js";
import {
  checkUpdates,
  paintUpdates,
  setUpdateMode,
  startUpdates,
} from "./updates.js";
import { animatePaneIn, setMotion } from "./motion.js";
import { identity, refreshIdentity, observeIdentity } from "./identity.js";
import {
  drawSidebar,
  toggleGroup,
  toggleHiddenRepositories,
  showProject,
  syncHint,
} from "./navigation.js";
import { inspector as localInspector } from "./review.js";
import { remoteHome, remoteInspector } from "./remote.js";
import { newTree } from "./file-tree.js";
const inspector = (s) =>
  s.root?.kind === "ssh" ? remoteInspector(s) : localInspector(s);

const state = {
  repos: [],
  spaces: [],
  roots: [],
  chats: [],
  settings: {},
  space: null,
  root: null,
  chat: null,
  active: [],
  namingPrompts: new Map(),
  syncSignals: {},
  terms: [],
  whichTerm: {},
  panel: "changes",
  screen: "home",
  terminalReturnScreen: null,
  file: null,
  changes: null,
  archive: false,
  plan: false,
  tree: newTree(),
  history: [],
  historyChat: null,
  historyFrom: null,
  older: false,
};
const S = state;
const panels = new Map();
let composerUI;
let connectionGeneration = 0;
let gitTimer = null;
let renderToken = 0,
  loadToken = 0,
  chatToken = 0,
  termModule = null,
  termImport = null,
  experience = null,
  experiencePromise = null,
  rerenderTimer = null;
const historyStack = [],
  forwardStack = [];
const getLocal = (k, fallback = "") => localStorage.getItem(k) ?? fallback;
const setLocal = (k, v) => localStorage.setItem(k, v);
const nameOf = (p) => providers[p] || p;
const themeMedia = matchMedia("(prefers-color-scheme: dark)");
let nativeLocale = "";
function theme() {
  const t = S.settings.theme || "system";
  document.documentElement.dataset.theme =
    t === "system" ? (themeMedia.matches ? "slate" : "light") : t;
  language(S.settings.language || "system");
  if (nativeLocale !== document.documentElement.lang) {
    nativeLocale = document.documentElement.lang;
    call("menu_language", { lang: nativeLocale }).catch((e) => {
      nativeLocale = "";
      toast(e);
    });
  }
  document.documentElement.dataset.rainbow = S.settings.rainbow || "on";
  setMotion(S.settings.motion);
  termModule?.recolor();
}
themeMedia.onchange = theme;
function remember() {
  const loc = {
    space: S.space?.id,
    root: S.root?.id,
    chat: S.chat?.id,
    screen: S.screen === "home" ? "home" : "chat",
    archive: S.archive,
  };
  setLocal("location", JSON.stringify(loc));
  return loc;
}
function record() {
  historyStack.push(remember());
  if (historyStack.length > 60) historyStack.shift();
  forwardStack.length = 0;
}
function select(spaceId, rootId, chatId) {
  S.space = S.spaces.find((w) => w.id === spaceId) || null;
  const roots = S.roots.filter((r) => r.space === S.space?.id);
  S.root = roots.find((r) => r.id === rootId) || roots[0] || null;
  const chats = S.chats.filter((c) => c.root === S.root?.id);
  S.chat = chats.find((c) => c.id === chatId) || chats[0] || null;
}
async function load() {
  const [data, active, terms] = await Promise.all([
    call("state"),
    call("active"),
    call("term_list"),
  ]);
  Object.assign(S, {
    repos: data.repos,
    repoPrefs: data.repoPrefs || [],
    spaces: data.spaces,
    roots: data.roots,
    chats: data.chats,
    active,
    terms,
    settings: Object.fromEntries(data.settings.map((r) => [r.key, r.value])),
  });
  select(S.space?.id, S.root?.id, S.chat?.id);
  theme();
}
async function navigate(space, root, chat, rememberHistory = true) {
  if (rememberHistory) record();
  const previousRoot = S.root?.id;
  select(space, root, chat);
  const checkout = S.root;
  if (checkout?.id !== previousRoot) {
    clearTimeout(gitTimer);
    gitTimer = null;
    S.tree = newTree();
    S.panel = panels.get(checkout?.id) || "files";
  }
  S.screen = S.space ? "chat" : "home";
  S.archive = false;
  S.file = null;
  S.changes = null;
  S.connected = false;
  S.connectMessage = "";
  const generation = ++connectionGeneration;
  if (checkout?.kind === "ssh") {
    S.screen = "remote";
    S.panel = "files";
    setPaneHidden("right", false);
  }
  await call("setting", { key: "location", value: JSON.stringify(remember()) });
  if (generation !== connectionGeneration) return;
  const local = checkout?.kind === "local" && !S.space?.archived;
  await Promise.all([
    call("watch", { root: local ? checkout.id : null }).catch(toast),
    local && selectDefaultShell(checkout.id).catch(toast),
  ]);
  if (generation !== connectionGeneration) return;
  await render();
  if (generation !== connectionGeneration) return;
  if (S.root?.kind === "ssh" && !S.space.archived) {
    await connectRemote();
  } else await refreshGit();
}
async function home(archive = false) {
  connectionGeneration++;
  await call("watch", { root: null });
  record();
  select(null);
  S.screen = "home";
  S.archive = archive;
  S.changes = null;
  await call("setting", { key: "location", value: JSON.stringify(remember()) });
  await render();
}
async function restore(loc) {
  if (!loc) return;
  await navigate(loc.space, loc.root, loc.chat, false);
  if (loc.screen === "home") {
    S.archive = !!loc.archive;
    S.screen = "home";
    await render();
  }
}
const pendingSignals = new Set();
let signalTimer = null,
  signalBusy = false;
function queueSignals(ids) {
  for (const id of ids) if (id) pendingSignals.add(id);
  if (signalTimer || signalBusy || !pendingSignals.size) return;
  signalTimer = setTimeout(async () => {
    signalTimer = null;
    signalBusy = true;
    const spaces = [...pendingSignals];
    pendingSignals.clear();
    try {
      const updates = await call("workspace_signals", { spaces });
      Object.assign(S.syncSignals, updates);
      for (const b of $$('#workspaces [data-action="workspace-close"]')) {
        if (!(b.dataset.id in updates)) continue;
        const local = updates[b.dataset.id] === true;
        b.dataset.local = String(local);
        b.title = syncHint(local);
        b.setAttribute(
          "aria-label",
          (S.spaces.find((w) => w.id === b.dataset.id)?.name || "") +
            " · " +
            b.title,
        );
      }
    } catch {
      /* A future focus or filesystem event retries a transient read. */
    } finally {
      signalBusy = false;
      queueSignals([]);
    }
  }, 160);
}
function visibleSignals() {
  return $$('#workspaces [data-action="workspace-close"]').map(
    (b) => b.dataset.id,
  );
}
function sidebar() {
  drawSidebar(S, historyStack.length, forwardStack.length, async (value) => {
    try {
      await savePref("space_order", value);
      sidebar();
    } catch (e) {
      toast(e);
    }
  });
  queueSignals(visibleSignals().filter((id) => !(id in S.syncSignals)));
}
observeIdentity(() => sidebar());
function homePage() {
  const items = S.spaces.filter((w) => Boolean(w.archived) === S.archive);
  const source = (location, glyph, title, detail) =>
    `<button data-action="add-project" data-location="${location}"><span class="source-icon">${icon(glyph, 20)}</span><span><strong>${title}</strong><small>${detail}</small></span>${icon("ChevronRight", 15)}</button>`;
  const list = items
    .map((w) => {
      const root = S.roots.find((r) => r.space === w.id);
      const repo = S.repos.find((p) => p.id === root?.repo);
      const remote = root?.kind === "ssh";
      const detail = (
        remote ? [root.host, root.path] : [repo?.name, root?.branch]
      )
        .filter(Boolean)
        .join(" · ");
      return `<button type="button" class="home-row" id="home-workspace-${esc(w.id)}" data-context="workspace" data-action="space" data-id="${esc(w.id)}" aria-haspopup="menu">${icon(remote ? "SquareTerminal" : "GitBranch")}<span class="home-item"><strong>${esc(w.name)}</strong><small title="${esc(detail)}">${esc(detail)}</small></span><span class="spacer"></span><small>${timeAgo(w.created)}</small>${icon("ChevronRight", 14)}</button>`;
    })
    .join("");
  $("#view").innerHTML =
    `<div class="page">${logo()}<div class="page-head"><h1>${t(S.archive ? "Archived workspaces" : items.length ? "Workspaces" : "Welcome to Eupalinos")}</h1>${items.length && !S.archive ? `<button class="secondary" data-action="create">${t("New workspace")}</button>` : ""}</div>${items.length ? `<div class="subhead">${t(S.archive ? "Archived workspaces" : "Recent workspaces")}</div>${list}` : S.archive ? `<p>${t("No archived workspaces.")}</p>` : `<p>${L("Choose a project to open a workspace.", "選擇專案，開啟工作區。")}</p><div class="home-sources">${source("local", "FolderOpen", L("Open a local repository", "開啟本機儲存庫"), L("Create a branch and work with an agent on this Mac.", "在這台 Mac 建立分支，開始與代理協作。"))}${source("remote", "SquareTerminal", t("Connect via SSH"), L("Browse remote files and open a terminal on the host.", "瀏覽遠端檔案，並在主機上開啟終端機。"))}</div>`}${S.repos.length && !S.archive ? `<div class="subhead">${t("Repositories")}</div>${S.repos.map((r) => row("create", "FolderGit2", r.name, "", `data-repo="${esc(r.id)}"`)).join("")}${row("add-project", "Plus", "Add project")}` : ""}</div>`;
}
function setPaneHidden(side, hidden) {
  $("#layout").classList.toggle(`hide-${side}`, hidden);
  $(`#${side}-pane`).inert = hidden;
}
function tabs() {
  const chats = S.chats.filter((c) => c.root === S.root?.id);
  const layout = $("#layout").classList;
  const name = S.space?.name || t(S.archive ? "Archive" : "Home");
  const menu = S.space ? 'aria-haspopup="menu" aria-expanded="false"' : "";
  const showLeft = layout.contains("hide-left")
    ? button(
        "left",
        "PanelLeft",
        "Show sidebar",
        'aria-controls="sidebar" aria-expanded="false"',
      )
    : "";
  $("#workspace-titlebar").innerHTML =
    `<button class="workspace-title" data-action="${S.space ? "workspace-menu" : "home"}" title="${esc(S.space ? name + " · " + t("Workspace options") : name)}" ${menu}>${esc(name)}</button><span class="spacer" data-tauri-drag-region></span>` +
    showLeft +
    button(
      "right",
      "PanelRight",
      "Toggle inspector",
      `aria-controls="inspector" aria-expanded="${!layout.contains("hide-right")}"`,
    );

  const bar = $("#chat-tabs");
  bar.hidden = !S.chat;
  if (!S.chat) {
    bar.replaceChildren();
    return;
  }
  bar.setAttribute("aria-label", L("Chats", "聊天"));
  const previous = bar.querySelector(".tab-strip");
  const scroll = previous?.scrollLeft || 0;
  const previousChat = previous?.querySelector(".on")?.dataset.id;
  const chatTabs = chats.map((c) => {
    const label = c.name === "New chat" ? t("New chat") : c.name;
    const selected = c.id === S.chat.id && S.screen === "chat";
    return `<button class="tab${selected ? " on" : ""}" ${selected ? 'aria-current="page"' : ""} data-action="switch-chat" data-id="${esc(c.id)}" title="${esc(label)}">${esc(label)}</button>`;
  });
  bar.innerHTML =
    `<div class="tab-strip">${chatTabs.join("")}</div>` +
    button("newchat", "Plus", "New chat");
  const strip = bar.querySelector(".tab-strip");
  strip.scrollLeft = scroll;
  const selected = strip.querySelector(".on");
  if (selected && selected.dataset.id !== previousChat)
    selected.scrollIntoView({ block: "nearest", inline: "nearest" });
}
function composer() {
  if (!composerUI) return;
  const old = $("#prompt"),
    focused = old && old === document.activeElement,
    range = focused ? [old.selectionStart, old.selectionEnd] : null;
  composerUI.drawComposer(S, act, composer, nameOf(S.chat?.provider) || "CLI");
  const trigger = $("#composer .model-control"),
    chat = S.chat;
  if (
    trigger &&
    chat &&
    hasCatalog(chat.provider) &&
    (!chat.model || !chat.effort || !chat.speed)
  ) {
    const choice = {
      provider: chat.provider,
      ...optionsFor(S.settings, chat.provider, chat),
    };
    const caption = trigger.innerHTML;
    liveChoice(S.settings, choice, chat.root)
      .then((next) => {
        if (trigger.isConnected && trigger.innerHTML === caption)
          paintModelChoice(trigger, next);
      })
      .catch((error) => {
        if (trigger.isConnected) trigger.title = String(error);
      });
  }
  if (focused && $("#prompt") && $("#prompt") !== old) {
    $("#prompt").focus({ preventScroll: true });
    $("#prompt").setSelectionRange(...range);
  }
}
async function chatView(token) {
  if (!S.chat) return;
  const chat = S.chat.id;
  const request = ++chatToken;
  const oldView = $("#view"),
    nearEnd =
      oldView.scrollHeight - oldView.scrollTop - oldView.clientHeight < 65;
  const { entries, older } = await call("transcript", {
    chat,
    from: S.historyChat === chat ? S.historyFrom : null,
  });
  if (
    token !== renderToken ||
    request !== chatToken ||
    S.screen !== "chat" ||
    S.chat?.id !== chat
  )
    return;
  composerUI?.queryUsage(chat).catch(toast);
  if (S.historyChat !== chat) S.historyFrom = null;
  S.historyChat = chat;
  S.history = entries;
  S.older = older;
  await displayChat(token, nearEnd);
}
async function displayChat(token, scroll = true) {
  const view = $("#view");
  const chat = S.chat.id;
  if (!S.history.length) {
    const naming = S.namingPrompts.get(chat);
    if (naming) {
      const { runningClock, syncClock } = await import("./transcript.js");
      if (
        token !== renderToken ||
        S.screen !== "chat" ||
        S.chat?.id !== chat ||
        S.history.length ||
        S.namingPrompts.get(chat) !== naming
      )
        return;
      view.innerHTML = `<article class="thread"><div class="message user">${esc(naming.prompt)}</div><div class="message system naming-status" role="status">${L("Naming workspace…", "正在為工作區命名⋯")}</div>${runningClock(naming.start)}</article>`;
      syncClock();
      return;
    }
    view.innerHTML = `<div class="chat-empty">${logo()}<h1>${esc(S.space.name)}</h1><p class="chat-scope">${icon("GitBranch", 13)}${esc(S.root.branch)}<span>·</span>${esc(nameOf(S.chat.provider))}</p>${S.space.archived ? "" : `<div class="chat-starters"><button type="button" data-action="draft-intro">${icon("BookOpen", 15)}${L("Explain this project", "認識這個專案")}</button><button type="button" data-action="attach">${icon("File", 15)}${t("Reference a file")}</button></div>`}</div>`;
    return;
  }
  const [{ markdown }, { renderThread }] = await Promise.all([
    import("./markdown.js"),
    import("./transcript.js"),
  ]);
  if (token !== renderToken || S.screen !== "chat" || S.chat?.id !== chat)
    return;
  renderThread(view, S.history, {
    active: S.active.includes(S.chat.id),
    expand: S.settings.tools_open === "on",
    older: S.older,
    markdown: (body) =>
      markdown(
        S.settings.strip_praise === "on"
          ? body.replace(/^you[’']re absolutely right[!.]?\s*/i, "")
          : body,
      ),
  });
  if (scroll) view.scrollTop = view.scrollHeight;
}
async function refreshGit(reloadFiles = false) {
  const n = ++loadToken,
    root = S.root?.id;
  if (!root) return;
  if (S.space?.archived) return inspector(S);
  if (S.root.kind === "ssh") {
    if (reloadFiles) S.tree.pages.clear();
    return remoteInspector(S);
  }
  const result = await call("status", { root }).catch((e) => ({
    items: [],
    error: String(e),
  }));
  if (n !== loadToken || S.root?.id !== root) return;
  S.changes = result;
  if (reloadFiles) S.tree.pages.clear();
  await inspector(S);
}
let lastView;
async function render() {
  const token = ++renderToken;
  if (S.screen === "chat" && S.chat && !composerUI) {
    composerUI = await import("./composer.js");
    if (token !== renderToken) return;
  }
  sidebar();
  tabs();
  composer();
  if (S.screen === "home" || !S.root) homePage();
  else if (S.screen === "remote") remoteHome(S);
  else if (S.screen === "chat") await chatView(token);
  else if (S.screen === "file") {
    const file = S.file;
    const current = () =>
      token === renderToken && S.screen === "file" && S.file === file;
    const { fileView } = await import("./file-view.js");
    if (!current()) return;
    await fileView(S, file, current);
  } else if (S.screen === "terminal")
    $("#view").innerHTML =
      `<div class="wide-term"><div class="fhead">${button("wide", "ArrowLeft", "Collapse terminal")}${t("Terminal")}</div><div class="term-mount" id="wide-mount"></div></div>`;
  if (token !== renderToken) return;
  // A transcript or file can repaint many times while the same view is open.
  const view =
    S.screen === "file"
      ? S.file
      : [S.screen, S.root?.id, S.chat?.id, S.archive].join("/");
  if (view !== lastView) {
    lastView = view;
    animatePaneIn($("#view"));
  }
  await Promise.all([inspector(S), dock()]);
}
function expandTerminal() {
  if (S.screen !== "terminal") S.terminalReturnScreen = S.screen;
  S.screen = "terminal";
  return render();
}
function collapseTerminal() {
  S.screen = S.terminalReturnScreen;
  S.terminalReturnScreen = null;
  return render();
}
async function terminalModule() {
  if (!termImport) {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = "./terminal.css";
    document.head.append(css);
    termImport = import("./terminal.js").then((m) => (termModule = m));
  }
  return termImport;
}
let dockToken = 0;
async function dock(focus = false) {
  const generation = ++dockToken,
    root = S.root?.id;
  if (S.space?.archived) {
    termModule?.detach();
    $("#dockhead").innerHTML = "";
    $("#dockbody").innerHTML = "";
    return;
  }
  const terms = S.terms.filter((x) => x.root === root),
    current = terms.find((x) => x.id === S.whichTerm[root]);
  $("#dockhead").innerHTML =
    `${S.root?.kind === "ssh" ? "" : `<button class="pane-tab ${!current ? "on" : ""}" data-action="dock-run">${t("Run")}</button>`}${terms.map((x) => `<button class="pane-tab ${x.id === current?.id ? "on" : ""}" data-action="term-tab" data-id="${x.id}">${esc(x.name)}</button>`).join("")}${root ? button("term-menu", "Plus", "New terminal", S.root?.kind === "ssh" ? "" : 'aria-haspopup="menu" aria-expanded="false"') : ""}<span class="spacer"></span>${current ? button("wide", "Maximize2", "Expand terminal") + button("term-close", "X", "Close terminal") : ""}`;
  const body = $("#dockbody");
  if (!current) termModule?.detach();
  if (!current && S.root?.kind === "ssh") {
    body.innerHTML = `<div class="run-empty"><button class="compact" data-action="remote-reconnect">${L("Connect SSH terminal", "連接 SSH 終端")}</button></div>`;
    return;
  }
  if (!current) {
    body.innerHTML = `<div class="run-empty"><div class="play-sign">${icon("Play", 36)}</div><button class="compact" data-action="run" ${root ? "" : "disabled"}>${t("Start Dev")} <kbd>⌘R</kbd></button><span>${t("Test your changes here.")}</span></div>`;
    return;
  }
  if (S.screen === "terminal")
    body.innerHTML = `<div class="run-empty">${L("Terminal expanded", "終端已展開")}</div>`;
  else if (!body.querySelector("#dock-mount"))
    body.innerHTML = '<div class="term-mount" id="dock-mount"></div>';
  const target = S.screen === "terminal" ? $("#wide-mount") : $("#dock-mount");
  const m = await terminalModule();
  if (generation === dockToken && target) m.mount(current.id, target, focus);
}
async function selectDefaultShell(root) {
  const selected = S.whichTerm[root];
  // null means the user selected Run or closed the last terminal.
  if (selected === null || S.terms.some((t) => t.id === selected)) return;
  const shell = await call("term_new", { root, kind: "shell", reuse: true });
  if (!S.terms.some((t) => t.id === shell.id)) S.terms.push(shell);
  if (S.whichTerm[root] === selected) S.whichTerm[root] = shell.id;
}
async function connectRemote() {
  const generation = ++connectionGeneration,
    root = S.root?.id;
  if (!root || S.root.kind !== "ssh") return;
  const all = await call("term_list");
  if (generation !== connectionGeneration) return;
  let live = all.find((t) => t.root === root && t.exit === null);
  if (!live) {
    live = await call("term_new", { kind: "remote", root });
    if (generation !== connectionGeneration) {
      await call("term_close", { id: live.id });
      return;
    }
  }
  S.terms = await call("term_list");
  if (generation !== connectionGeneration) return;
  S.whichTerm[root] = live.id;
  await dock(true);
  for (
    let i = 0;
    i < 180 && generation === connectionGeneration && S.root?.id === root;
    i++
  ) {
    if (await call("remote_connected", { root })) {
      if (generation !== connectionGeneration) return;
      S.connected = true;
      S.connectMessage = "";
      S.tree.pages.clear();
      await remoteInspector(S);
      return;
    }
    if (i % 4 === 0) {
      const sessions = await call("term_list");
      const session = sessions.find((t) => t.id === live.id);
      if (!session || session.exit !== null) {
        S.connected = false;
        S.connectMessage =
          "SSH disconnected. Check the terminal, then reconnect.";
        await remoteInspector(S);
        return;
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (generation === connectionGeneration) {
    S.connectMessage = "Finish authentication in the terminal, then reconnect.";
    await remoteInspector(S);
  }
}
function editRemote(target, space) {
  if (target?.kind !== "ssh" || !space) return;
  modal(
    "Edit SSH connection",
    field("SSH destination", "host", target.host, "required autofocus") +
      field("Remote project folder", "path", target.path, "required") +
      field("Workspace name", "name", space.name, "required") +
      `<p class="hint">${L("Saving closes this project’s open SSH terminals and reconnects.", "儲存後會關閉這個專案的 SSH 終端，再重新連線。")}</p>`,
    async (f) => {
      const res = await call("remote_edit", { ...f, root: target.id });
      if (S.root?.id === target.id) termModule?.detach();
      for (const t of (await call("term_list")).filter(
        (t) => t.root === target.id,
      ))
        await call("term_close", { id: t.id });
      await load();
      $("#dialog").close();
      if (S.root?.id === target.id) await navigate(res.space, res.root);
      else await render();
    },
    "Connect",
  );
}
async function newTerminal(kind, extra = {}) {
  if (!S.root) throw Error("Open a workspace first");
  const item = await call("term_new", { root: S.root.id, kind, ...extra });
  if (!S.terms.some((t) => t.id === item.id)) S.terms.push(item);
  S.whichTerm[item.root] = item.id;
  if (S.root?.id !== item.root) return;
  $("#dialog").close();
  await dock(true);
}
function inputPrompt(text) {
  if (!S.chat) return;
  const k = "draft." + S.chat.id;
  setLocal(k, [getLocal(k), text].filter(Boolean).join("\n"));
  S.screen = "chat";
  render()
    .then(() => $("#prompt")?.focus())
    .catch(toast);
}
async function addProject(location = "local") {
  const { openProjectPicker } = await import("./project-picker.js");
  if ($("#project-picker").open) return;
  $("#dialog").close();
  openProjectPicker({
    location,
    repos: S.repos,
    repoPrefs: S.repoPrefs,
    defaultHost: S.settings.ssh,
    terminalModule,
    async local(repo) {
      await load();
      refreshIdentity(true).catch(toast);
      await render();
      await workspaceForm(repo);
    },
    async remote(result) {
      showProject("ssh");
      await load();
      await navigate(result.space, result.root);
    },
  });
}
async function workspaceForm(repoId, { attachTo, startFrom = false } = {}) {
  const attach = !!attachTo;
  if (!S.repos.length && !attach) return addProject();
  const space = attachTo?.space;
  const attachBranch = attach
    ? (attachTo.branch || attachTo.base).split("/").pop()
    : undefined;
  const repos = S.repos.filter(
    (r) =>
      !attach ||
      !S.roots.some((root) => root.repo === r.id && root.space === space),
  );
  async function addRepository() {
    const { openProjectPicker } = await import("./project-picker.js");
    const id = await new Promise((resolve) =>
      openProjectPicker({
        localOnly: true,
        repos,
        repoPrefs: S.repoPrefs,
        terminalModule,
        local: (id) => resolve(id),
        onClose: () => resolve(null),
      }),
    );
    if (!id) return;
    await load();
    sidebar();
    refreshIdentity(true).catch(toast);
    if (attach && S.roots.some((r) => r.space === space && r.repo === id))
      throw Error(
        L(
          "This project is already in the workspace.",
          "工作區已經包含此專案。",
        ),
      );
    return S.repos.find((r) => r.id === id);
  }
  if (!repos.length) {
    const repo = await addRepository();
    if (!repo) return;
    repos.push(repo);
  }
  const { openWorkspaceForm } = await import("./workspace-form.js");
  openWorkspaceForm({
    repos,
    repoId: repos.some((r) => r.id === repoId) ? repoId : repos[0].id,
    attachBranch,
    startFrom,
    state: S,
    manageModels: editPresets,
    repoPrefs: S.repoPrefs,
    addRepository,
    commandEnter: S.settings.send_key === "command",
    prefixFor: (id, projectPrefix) =>
      repoPref(
        id,
        "prefix",
        projectPrefix || S.settings.branch_prefix || "feat/",
      ),
    baseFor: (id, projectBase) =>
      repoPref(id, "base", projectBase || S.settings.default_base),
    create: (values) =>
      call("root_add", { ...values, ...(attach ? { space } : {}) }),
    async enter(result, repo, draft, options, clips = []) {
      composerUI ||= await import("./composer.js");
      const returnTarget = document.activeElement;
      const prompt = draft?.trim(),
        key = "draft." + result.chat;
      if (prompt) setLocal(key, draft);
      if (clips.length) composerUI.seedParts(result.chat, result.root, clips);
      const launch = (async () => {
        if (
          !result.naming &&
          S.repos.find((r) => r.id === repo)?.setup?.trim()
        ) {
          await call("term_new", {
            root: result.root,
            kind: "setup",
          });
        }
        if (prompt || clips.length) {
          const readyClips = await composerUI.prepareParts(
            result.chat,
            result.root,
          );
          await startTurn(
            {
              chat: result.chat,
              prompt: composerUI.promptText(draft, readyClips),
              images: readyClips
                .filter((c) => c.mime.startsWith("image/"))
                .map((c) => c.path),
              ...options,
              plan: S.plan,
            },
            result.naming,
          );
          if (getLocal(key) === draft) localStorage.removeItem(key);
          composerUI.clearParts(result.chat, readyClips);
        }
      })().then(
        () => null,
        (e) => e,
      );
      showProject(repo);
      await load();
      setPaneHidden("right", false);
      setLocal("hide-right", "0");
      await navigate(result.space, result.root, result.chat);
      if (
        S.chat?.id === result.chat &&
        (document.activeElement === document.body ||
          document.activeElement === returnTarget)
      )
        $("#prompt")?.focus();
      const startError = await launch;
      await load();
      if (S.chat?.id === result.chat) await render();
      if (startError)
        toast(
          prompt
            ? L(
                "Workspace created. Your message is saved as a draft. ",
                "工作區已建立，訊息已保留在草稿。",
              ) + String(startError)
            : startError,
        );
    },
  });
}
async function newChatForm() {
  const { openNewChat } = await import("./model-picker.js");
  openNewChat(S, editPresets, async (space, root, id) => {
    await load();
    await navigate(space, root, id);
    $("#prompt")?.focus();
  });
}
async function editPresets() {
  const draft = $("#dialog");
  const form = draft.open && draft.querySelector("form");
  if (form) draft.dataset.editingPresets = "true";
  const restore = () => {
    delete draft.dataset.editingPresets;
    if (form?.isConnected && !draft.open) {
      draft.showModal();
      form.querySelector(".model-control")?.focus();
    }
  };
  await (await getExperience()).show("models", "Scripts", restore);
}
let zoomWrite = Promise.resolve(),
  zoomIntent = null;
async function savePref(key, value) {
  await call("setting", { key, value });
  S.settings[key] = value;
  theme();
  if (key === "update_mode") setUpdateMode(value);
  else if (key === "language") paintUpdates();
}
function changeZoom(percent) {
  zoomIntent = Math.max(70, Math.min(160, Math.round(percent / 10) * 10));
  const n = zoomIntent;
  zoomWrite = zoomWrite
    .catch(() => {})
    .then(async () => {
      await call("zoom", { percent: n });
      S.settings.zoom = String(n);
      // Native window buttons stay the same size when the webview zooms.
      document.documentElement.style.setProperty(
        "--window-control-gutter",
        `${8200 / n}px`,
      );
      if (zoomIntent === n) zoomIntent = null;
    });
  return zoomWrite;
}
async function getExperience() {
  if (!experiencePromise)
    experiencePromise = import("./settings.js").then(
      (m) =>
        (experience = m.createSettings({
          s: S,
          save: savePref,
          changeZoom,
          underlay: render,
          act,
        })),
    );
  return experiencePromise;
}
async function settings(id = "general", tab = "Scripts") {
  await load();
  return (await getExperience()).show(id || "general", tab);
}
function repoPref(id, key, otherwise) {
  return (
    S.repoPrefs?.find((p) => p.repo === id && p.key === key)?.value || otherwise
  );
}
function renameSpace(space, fieldName, caption) {
  if (!space) return;
  modal(
    caption,
    field(
      caption,
      "value",
      space[fieldName],
      fieldName === "name" ? "required autofocus" : "autofocus",
    ),
    async (f) => {
      await call("space_edit", {
        space: space.id,
        field: fieldName,
        value: f.value,
      });
      await load();
      await render();
    },
  );
}

async function openContextMenu(target, focusTarget, point) {
  if (!target) return;
  const { contextMenu } = await import("./workspace-menu.js");
  const row = document.getElementById(target.id);
  if (row && !row.closest("[inert]")) contextMenu(S, row, focusTarget, point);
}
const starting = new Map();
async function startTurn(
  job,
  naming = S.roots.find(
    (r) => r.id === S.chats.find((c) => c.id === job.chat)?.root,
  )?.naming,
) {
  if (naming)
    S.namingPrompts.set(job.chat, { prompt: job.prompt, start: Date.now() });
  const request = call("send", job);
  starting.set(job.chat, request);
  try {
    return await request;
  } finally {
    if (naming) S.namingPrompts.delete(job.chat);
    if (starting.get(job.chat) === request) starting.delete(job.chat);
  }
}
const preparingModel = new Set();
async function send(forceQueue = false) {
  const input = $("#prompt");
  if (!input || !S.chat) return;
  const chat = S.chat.id,
    root = S.root.id,
    clips = composerUI.parts(chat),
    text = input.value.trim();
  if (composerUI.busyFiles(chat))
    throw Error(
      L("Wait for the attachment to finish.", "請等候附件載入完成。"),
    );
  if (!text && !clips.length) return;
  await composerUI.prepareParts(chat, root);
  const prompt = composerUI.promptText(text, clips);
  if (preparingModel.has(chat)) return;
  preparingModel.add(chat);
  let options;
  try {
    options = await liveChoice(
      S.settings,
      {
        provider: S.chat.provider,
        ...optionsFor(S.settings, S.chat.provider, S.chat),
      },
      root,
    );
  } finally {
    preparingModel.delete(chat);
  }
  if (
    S.chat?.id !== chat ||
    $("#prompt")?.value.trim() !== text ||
    JSON.stringify(composerUI.parts(chat).map((p) => p.path)) !==
      JSON.stringify(clips.map((p) => p.path))
  )
    return;
  const job = {
    chat,
    prompt,
    images: clips.filter((c) => c.mime.startsWith("image/")).map((c) => c.path),
    ...options,
    plan: S.plan,
  };
  const queued =
    S.active.includes(chat) || starting.has(chat) || draining.has(chat);
  if (queued) {
    composerUI.enqueue(chat, job);
  } else {
    S.active.push(chat);
  }
  localStorage.removeItem("draft." + chat);
  composerUI.clearParts(chat, clips);
  composer();
  try {
    if (queued) {
      if (starting.has(chat)) await starting.get(chat).catch(() => {});
      if (!forceQueue && S.settings.followup === "interrupt")
        await call("stop", { chat });
      if (!(await call("active")).includes(chat)) await drainQueue(chat);
      return;
    }
    await startTurn(job);
    await drainQueue(chat);
    await load();
    if (S.root?.id === root && S.chat?.id === chat) {
      tabs();
      composer();
      await chatView(renderToken);
      $("#prompt")?.focus();
    }
  } catch (e) {
    if (!queued) {
      S.active = S.active.filter((c) => c !== chat);
      localStorage.setItem(
        "draft." + chat,
        [text, localStorage.getItem("draft." + chat)]
          .filter(Boolean)
          .join("\n"),
      );
      composerUI.restoreParts(chat, clips);
      composer();
    }
    throw e;
  }
}
const draining = new Set();
async function drainQueue(chat) {
  if (!composerUI) return;
  const owner = S.chats.find((c) => c.id === chat);
  if (archiving.has(S.roots.find((r) => r.id === owner?.root)?.space)) return;
  if (draining.has(chat) || starting.has(chat)) return;
  draining.add(chat);
  try {
    while (!(await call("active")).includes(chat)) {
      const next = composerUI.takeNext(chat, owner?.provider);
      if (!next) break;
      try {
        await startTurn(next);
      } catch (e) {
        localStorage.setItem(
          "draft." + chat,
          [next.prompt, localStorage.getItem("draft." + chat)]
            .filter(Boolean)
            .join("\n"),
        );
        throw e;
      }
    }
  } finally {
    draining.delete(chat);
    if (S.chat?.id === chat) composer();
  }
}
const archiving = new Set();
const completedArchiveHooks = new Map();
async function archiveSpace(space, confirmation) {
  if (archiving.has(space.id)) return;
  archiving.add(space.id);
  try {
    if (
      !space.archived &&
      (!confirmation || completedArchiveHooks.get(space.id) !== confirmation)
    ) {
      const hooks = S.roots.filter(
        (r) =>
          r.space === space.id &&
          r.repo &&
          repoPref(r.repo, "archive_script", "").trim(),
      );
      for (const root of hooks) {
        const term = await call("term_new", { root: root.id, kind: "archive" });
        S.terms.push(term);
        S.whichTerm[root.id] = term.id;
        if (S.root?.id === root.id) await dock();
        for (;;) {
          const live = (await call("term_list")).find((t) => t.id === term.id);
          if (!live || live.exit !== null) {
            if (live?.exit !== 0)
              throw Error(
                L(
                  "Archive command failed. See its terminal for output.",
                  "封存指令未完成，請檢查終端輸出。",
                ),
              );
            break;
          }
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      if (hooks.length && confirmation) {
        const latest = await call("workspace_close_preview", {
          space: space.id,
        });
        completedArchiveHooks.set(space.id, latest.token);
      }
    }
    await call("space_edit", {
      space: space.id,
      field: "archived",
      value: !space.archived,
      ...(confirmation ? { confirmation } : {}),
    });
    completedArchiveHooks.delete(space.id);
    if (!space.archived) {
      for (const r of S.roots.filter((r) => r.space === space.id))
        delete S.whichTerm[r.id];
    }
    await load();
    if (S.space?.id === space.id) await home();
    else {
      sidebar();
      if (S.screen === "home") homePage();
    }
  } finally {
    archiving.delete(space.id);
  }
}
async function showFile(kind, path, extras = {}) {
  S.file = { kind, path, ...extras };
  S.screen = "file";
  await render();
}
async function act(a, el) {
  const id = el?.dataset.id,
    path = el?.dataset.path,
    d = $("#dialog");
  const targetSpace = el?.dataset.space
    ? S.spaces.find((w) => w.id === el.dataset.space)
    : S.space;
  const targetRoot = el?.dataset.root
    ? S.roots.find((r) => r.id === el.dataset.root)
    : S.root;
  if (
    d.open &&
    [
      "space",
      "home",
      "archive",
      "switch-root",
      "switch-chat",
      "term-tab",
      "snapshot",
      "reveal",
      "pick-path",
    ].includes(a)
  )
    d.close();
  switch (a) {
    case "remote-edit":
      return editRemote(targetRoot, targetSpace);
    case "remote-reconnect":
      d.close();
      if (targetRoot?.kind !== "ssh" || !targetSpace) return;
      return targetRoot.id === S.root?.id
        ? connectRemote()
        : navigate(targetSpace.id, targetRoot.id);
    case "remote-expand":
      await expandTerminal();
      if (!S.whichTerm[S.root.id]) await connectRemote();
      return;
    case "dir":
    case "remote-dir": {
      const tree = S.tree;
      if (tree.expanded.has(path)) {
        for (const key of [...tree.expanded])
          if (key === path || key.startsWith(path + "/")) {
            tree.expanded.delete(key);
            tree.pages.delete(key);
          }
      } else tree.expanded.add(path);
      return inspector(S);
    }
    case "more":
    case "remote-more": {
      const tree = S.tree,
        old = tree.pages.get(path);
      if (!old?.more) return;
      const next = await call(
        S.root.kind === "ssh" ? "remote_list" : "list_directory",
        {
          root: S.root.id,
          path,
          offset: old.items.length,
        },
      );
      if (tree !== S.tree || tree.pages.get(path) !== old) return;
      tree.pages.set(path, {
        items: [...old.items, ...next.items],
        more: next.more,
      });
      return inspector(S);
    }
    case "remote-file":
    case "remote-diff":
      return showFile(a.replace("-", "_"), path);
    case "home":
      return home();
    case "archive":
      return home(true);
    case "search":
      return (await import("./quick-search.js")).searchForm(S);
    case "dismiss":
      return d.close();
    case "create":
      return el?.dataset.repo || S.root?.repo || (!S.root && S.repos.length)
        ? workspaceForm(el?.dataset.repo || S.root?.repo)
        : addProject();
    case "create-from":
      return workspaceForm(el.dataset.repo, { startFrom: true });
    case "project-menu":
    case "workspace-list-menu":
      return openContextMenu(el.closest("[data-context]"), el);
    case "project-settings":
      return settings(el.dataset.repo);
    case "project-visibility": {
      const repo = el.dataset.repo;
      const value =
        repoPref(repo, "sidebar_hidden", "off") === "on" ? "off" : "on";
      await call("repo_pref", { repo, key: "sidebar_hidden", value });
      await load();
      sidebar();
      return;
    }
    case "toggle-hidden-projects":
      toggleHiddenRepositories();
      sidebar();
      return;
    case "project-remove": {
      const repo = S.repos.find((r) => r.id === el.dataset.repo);
      if (!repo) return;
      return modal(
        "Remove project?",
        `<p>${esc(
          L(
            `Remove “${repo.name}” and its settings from Eupalinos? The repository stays at its current location.`,
            `要從 Eupalinos 移除「${repo.name}」及其設定嗎？儲存庫會留在原本的資料夾。`,
          ),
        )}</p><p class="hint">${esc(repo.path)}</p>`,
        async () => {
          await call("repo_remove", { repo: repo.id });
          await load();
          await render();
        },
        "Remove project",
      );
    }
    case "add-project":
      return addProject(el?.dataset.location);
    case "attach-repo":
      if (targetSpace && !targetSpace.archived && targetRoot?.kind === "local")
        return workspaceForm(null, { attachTo: targetRoot });
      return;
    case "space":
      return navigate(id, el?.dataset.root, el?.dataset.chat);
    case "switch-root":
      if (targetSpace) return navigate(targetSpace.id, id);
      return;
    case "switch-chat":
      return navigate(S.space.id, S.root.id, id);
    case "back":
      if (historyStack.length) {
        forwardStack.push(remember());
        await restore(historyStack.pop());
      }
      return;
    case "forward":
      if (forwardStack.length) {
        historyStack.push(remember());
        await restore(forwardStack.pop());
      }
      return;
    case "left":
    case "right": {
      const pane = $(`#${a}-pane`);
      const hide = !pane.inert;
      const focused = document.activeElement;
      const restoreFocus = focused === el || (hide && pane.contains(focused));
      setPaneHidden(a, hide);
      setLocal("hide-" + a, hide ? "1" : "0");
      tabs();
      if (restoreFocus) {
        const toolbar = a === "left" && !hide ? "#chrome" : "#tabs";
        $(`${toolbar} [data-action="${a}"]`).focus({ preventScroll: true });
      }
      return;
    }
    case "workspace-menu": {
      const { workspaceMenu } = await import("./workspace-menu.js");
      if (el?.isConnected) workspaceMenu(S, el, S.space, S.root, {}, S.chat);
      return;
    }
    case "newchat":
      if (S.root?.kind === "ssh") return newTerminal("remote");
      return newChatForm();
    case "rename-space":
      return renameSpace(targetSpace, "name", "Workspace name");
    case "section":
      return renameSpace(targetSpace, "section", "Sidebar section");
    case "rename-chat": {
      const chat = id ? S.chats.find((c) => c.id === id) : S.chat;
      if (!chat) return;
      return modal(
        "Rename chat",
        field("Name", "name", chat.name, "required"),
        async (f) => {
          await call("rename_chat", { chat: chat.id, ...f });
          await load();
          tabs();
        },
      );
    }
    case "workspace-close":
    case "archive-toggle": {
      d.close();
      const space =
        a === "workspace-close"
          ? S.spaces.find((w) => w.id === id)
          : targetSpace;
      if (!space) return;
      if (
        space.archived ||
        !S.roots.some((r) => r.space === space.id && r.kind === "local")
      )
        return archiveSpace(space);
      const { openCloseWorkspace } = await import("./workspace-close.js");
      return openCloseWorkspace(space, S.roots, archiveSpace, (id) =>
        queueSignals([id]),
      );
    }
    case "pin": {
      if (!targetSpace) return;
      const f = "pinned";
      await call("space_edit", {
        space: targetSpace.id,
        field: f,
        value: !targetSpace[f],
      });
      d.close();
      await load();
      await render();
      return;
    }
    case "zoom-in":
    case "zoom-out":
    case "zoom-reset": {
      await changeZoom(
        a === "zoom-reset"
          ? 100
          : (zoomIntent ?? Number(S.settings.zoom || 100)) +
              (a === "zoom-in" ? 10 : -10),
      );
      experience?.refresh();
      return;
    }
    case "machine":
      return actionMenu(
        el,
        L("This Mac", "這台 Mac"),
        row("account-page", "UserCircle", t("Account")) +
          row("add-project", "FolderOpen", t("Add project")) +
          row("preferences", "Settings2", t("Settings")),
      );
    case "repo-toggle":
      toggleGroup(id);
      return;
    case "help":
      return settings("shortcuts");
    case "account-page":
      return settings("account");
    case "usage-page":
      return settings("usage");
    case "preferences":
      return settings();
    case "toggle-file-search": {
      if (!S.root || S.panel !== "files" || S.space?.archived) return;
      const tree = S.tree;
      tree.searchOpen = !tree.searchOpen;
      if (!tree.searchOpen) tree.filter = "";
      const update = inspector(S);
      const target = tree.searchOpen
        ? $("#file-filter")
        : $('#inspect-actions [data-action="toggle-file-search"]');
      target?.focus({ preventScroll: true });
      return update;
    }
    case "panel": {
      const changed = S.panel !== id;
      const root = S.root?.id;
      S.panel = id;
      if (S.root?.kind === "local") panels.set(root, id);
      await inspector(S);
      if (changed && S.panel === id && S.root?.id === root)
        animatePaneIn($("#inspect-content"));
      return;
    }
    case "refresh":
      return refreshGit(true);
    case "reveal":
      if (targetRoot?.kind === "local")
        await call("reveal", {
          root: targetRoot.id,
          ...(el?.dataset.scope !== "workspace" &&
          !d.open &&
          S.screen === "file" &&
          S.file?.path
            ? { path: S.file.path }
            : {}),
        });
      return;
    case "edit-file": {
      if (S.file?.kind !== "file") return;
      const file = S.file,
        root = S.root.id;
      const current = () =>
        S.root?.id === root && S.screen === "file" && S.file === file;
      const { editFile } = await import("./file-view.js");
      if (!current()) return;
      return editFile(root, file.path, current, async () => {
        await render();
        await refreshGit();
      });
    }
    case "page-prev":
    case "page-next":
      S.file.page = Math.max(
        0,
        (S.file.page || 0) + (a === "page-next" ? 1 : -1),
      );
      return render();
    case "diff":
    case "file":
      return showFile(a, path);
    case "snapshot":
      return showFile("snapshot", "", { id });
    case "chat":
      S.screen = S.root?.kind === "ssh" ? "remote" : "chat";
      return render();
    case "older": {
      const cid = S.chat.id,
        before = S.history[0].seq,
        old = $("#view").scrollHeight;
      const { entries: added, older } = await call("transcript", {
        chat: cid,
        before,
      });
      if (
        S.chat?.id !== cid ||
        S.screen !== "chat" ||
        S.history[0]?.seq !== before
      )
        return;
      ++chatToken;
      S.history.unshift(...added);
      S.historyFrom = S.history[0].seq;
      S.older = older;
      await displayChat(renderToken, false);
      $("#view").scrollTop = $("#view").scrollHeight - old;
      return;
    }
    case "toggle-usage":
      await savePref(
        "usage_strip",
        S.settings.usage_strip === "off" ? "on" : "off",
      );
      composer();
      $('#composer [data-action="toggle-usage"]')?.focus();
      return;
    case "send":
      return send(el?.dataset.queue === "1");
    case "stop":
      return call("stop", { chat: S.chat.id });
    case "plan":
      S.plan = !S.plan;
      composer();
      $('#composer [data-action="plan"]')?.focus();
      return;
    case "attach-menu":
      return actionMenu(
        el,
        t("Add attachment"),
        row(
          "image-attach",
          "ImagePlus",
          L("Attach an image or text file…", "加入圖片或文字檔⋯"),
        ) + row("attach", "File", t("Reference a workspace file")),
        { above: true },
      );
    case "image-attach": {
      d.close();
      composerUI.pickFiles(S.chat?.id);
      return;
    }
    case "remove-clip":
      composerUI.removePart(S.chat.id, path);
      composer();
      $("#prompt")?.focus();
      return;
    case "preview-attachment": {
      const { previewAttachment } = await import("./attachments.js");
      return previewAttachment(
        { path, name: el.dataset.name || path.split("/").pop() },
        S.root.id,
      );
    }
    case "resume-queue":
      composerUI.resumeQueue(S.chat.id);
      return drainQueue(S.chat.id);
    case "clear-queue":
      composerUI.discardQueue(S.chat.id);
      composer();
      return;
    case "artifact-open":
      return call("artifact_open", { root: S.root.id, name: el.dataset.name });
    case "github-items": {
      const repo = el?.dataset.repo || S.root?.repo;
      if (!repo) return;
      const kind = el?.dataset.kind || "issue";
      const info = S.repos.find((r) => r.id === repo);
      const tabs =
        row(
          "github-items",
          "CircleDot",
          t("Issues"),
          "",
          `data-repo="${repo}" data-kind="issue"`,
        ) +
        row(
          "github-items",
          "GitPullRequest",
          t("Pull requests"),
          "",
          `data-repo="${repo}" data-kind="pr"`,
        );
      const dlg = modal(
          info?.name || "GitHub",
          tabs + '<div id="gh-list" aria-live="polite">…</div>',
        ),
        target = dlg.querySelector("#gh-list");
      try {
        const items = await call("github_items", { repo, kind });
        target.innerHTML =
          items
            .map((i) =>
              row(
                "github-open",
                kind === "issue" ? "CircleDot" : "GitPullRequest",
                "#" + i.number + "  " + i.title,
                "",
                `data-repo="${repo}" data-kind="${kind}" data-number="${i.number}"`,
              ),
            )
            .join("") ||
          `<p class="hint">${L("No open items.", "沒有開啟中的項目。")}</p>`;
      } catch (e) {
        target.textContent = String(e);
      }
      return;
    }
    case "github-open":
      return call("github_open", {
        repo: el.dataset.repo,
        kind: el.dataset.kind,
        number: Number(el.dataset.number),
      });
    case "draft-intro":
      return inputPrompt(
        L(
          "Explain how this project is organized and where to start reading the code.",
          "說明這個專案的架構，以及適合從哪裡開始讀程式碼。",
        ),
      );
    case "attach":
      return (await import("./quick-search.js")).filesPrompt(S.root.id);
    case "pick-path":
      return inputPrompt("@" + path);
    case "agent-options": {
      const { openChatPicker } = await import("./model-picker.js");
      return openChatPicker(S, editPresets, () => act("agent-terminal"));
    }
    case "term-menu":
      if (!S.root) return;
      if (S.root.kind === "ssh") return newTerminal("remote");
      return actionMenu(
        el,
        t("New terminal"),
        row("shell", "Terminal", "Local shell") +
          row("ssh-form", "Unplug", "Connect with SSH…") +
          row("agent-terminal", "SquareTerminal", "Interactive agent CLI") +
          row("run", "Play", "Run repository action") +
          row("setup", "Settings2", "Run setup command"),
      );
    case "shell":
      return newTerminal("shell");
    case "agent-terminal":
      return newTerminal("agent", { provider: S.chat.provider });
    case "ssh-form":
      return modal(
        "Connect with SSH",
        field(
          "Destination",
          "host",
          S.settings.ssh,
          'required placeholder="user@host or config alias"',
        ) +
          `<p class="hint">${L("Uses your macOS OpenSSH configuration and SSH agent.", "使用 macOS 上的 OpenSSH 設定與 SSH agent。")}</p>`,
        (f) => newTerminal("ssh", f),
        "Connect",
      );
    case "run":
    case "setup": {
      if (S.root?.kind === "ssh") return act("remote-expand");
      if (!S.root) throw Error("Open a workspace first");
      const repo = S.repos.find((r) => r.id === S.root.repo),
        kind = a === "run" ? "action" : "setup";
      if (kind === "action") {
        const running = (await call("term_list")).find(
          (t) => t.root === S.root.id && t.name === "Run" && t.exit === null,
        );
        if (running) {
          S.whichTerm[S.root.id] = running.id;
          return act("term-close");
        }
      }
      if (!repo[kind]?.trim()) {
        await settings(repo.id, "Actions");
        return;
      }
      return newTerminal(kind);
    }
    case "dock-run":
      if (S.root) S.whichTerm[S.root.id] = null;
      if (S.screen === "terminal") return collapseTerminal();
      return dock();
    case "term-tab":
      S.whichTerm[S.root.id] = id;
      return dock(true);
    case "wide":
      return S.screen === "terminal" ? collapseTerminal() : expandTerminal();
    case "term-close": {
      const root = S.root.id,
        current = S.whichTerm[root];
      return modal(
        "Close terminal?",
        `<p>${L("Closing this terminal ends its process.", "關閉此終端會結束其中執行的程序。")}</p>`,
        async () => {
          if (S.root?.id === root && S.whichTerm[root] === current)
            termModule?.detach();
          await call("term_close", { id: current });
          S.terms = S.terms.filter((t) => t.id !== current);
          if (S.whichTerm[root] === current)
            S.whichTerm[root] =
              S.terms.find((t) => t.root === root && t.name === "Terminal")
                ?.id ?? null;
          if (S.root?.id !== root) return;
          if (S.root?.kind === "ssh") {
            S.connected = false;
            S.connectMessage = "SSH terminal closed. Reconnect to browse.";
            if (S.screen !== "terminal") await inspector(S);
          }
          if (S.screen === "terminal") return collapseTerminal();
          await dock();
        },
        "Close terminal",
      );
    }
    case "checkpoints":
    case "recover": {
      const root = S.root?.id;
      if (!root) return;
      const preview = await import("./file-view.js");
      if (S.root?.id !== root) return;
      return a === "checkpoints"
        ? preview.checkpoints(S, root)
        : preview.recoverCheckpoint(root, id);
    }
    case "todo":
    case "comment": {
      const line = Number(el?.dataset.line) || 0;
      const f = a === "comment" ? S.file?.path || "" : "";
      if (a === "comment" && !f) return;
      return modal(
        a === "todo" ? "Add a todo" : "Review comment",
        `${f ? `<p class="hint">${esc(f)} · ${esc(el.dataset.side || "new")} line ${line}</p>` : ""}<label>${t(a === "todo" ? "Task" : "Comment")}<textarea name="body" rows="3" required autofocus></textarea></label>`,
        async (form) => {
          await call("note_add", {
            root: S.root.id,
            kind: a === "todo" ? "todo" : "comment",
            path: f,
            line,
            body:
              el?.dataset.side === "old"
                ? "[old line] " + form.body
                : form.body,
          });
          await inspector(S);
        },
      );
    }
    case "toggle-note":
      await call("note_toggle", { id });
      return inspector(S);
    case "review-comments": {
      const notes = (await call("notes", { root: S.root.id })).filter(
        (n) => !n.done,
      );
      if (!notes.length) {
        toast("No open review feedback.");
        return;
      }
      return inputPrompt(
        notes
          .map(
            (n) => `- ${n.path ? n.path + ":" + n.line + " — " : ""}${n.body}`,
          )
          .join("\n"),
      );
    }
    case "gitmenu":
      return actionMenu(
        el,
        t("Git actions"),
        row("github-items", "Github", t("Issues & PRs")) +
          row("commits", "GitCommitHorizontal", "Commit history") +
          row("commit", "Check", "Commit staged changes…") +
          row("checkpoints", "History", "Checkpoints") +
          (S.file?.path && S.screen === "file"
            ? row("stage", "Plus", "Stage this file") +
              row("unstage", "Undo2", "Unstage this file")
            : "") +
          row(
            "reveal",
            "Folder",
            "Reveal worktree in Finder",
            "",
            'data-scope="workspace"',
          ),
      );
    case "stage":
    case "unstage":
      await call(a, { root: S.root.id, path: S.file.path });
      d.close();
      await refreshGit();
      return render();
    case "commit":
      return modal(
        "Commit staged changes",
        field("Commit message", "message", "", "required autofocus"),
        async (f) => {
          await call("commit", { root: S.root.id, ...f });
          await refreshGit();
        },
        "Commit",
      );
    case "commits": {
      const logs = await call("commits", { root: S.root.id });
      return modal(
        "Commit history",
        logs
          .map((l) => {
            const [sha, ...s] = l.split("\t");
            return row(
              "commit-files",
              "GitCommitHorizontal",
              s.join(" "),
              `<kbd>${esc(sha.slice(0, 7))}</kbd>`,
              `data-id="${esc(sha)}"`,
            );
          })
          .join(""),
      );
    }
    case "commit-files": {
      const files = await call("commit_files", { root: S.root.id, commit: id });
      return modal(
        "Changed files",
        files
          .map((p) =>
            row(
              "commit-file",
              "FileDiff",
              p,
              "",
              `data-id="${id}" data-path="${esc(p)}"`,
            ),
          )
          .join("") || '<p class="hint">No changed files.</p>',
      );
    }
    case "commit-file":
      d.close();
      return showFile("diff", path, { scope: "commit", commit: id });
  }
}
installChoiceFields();
$("#file-filter").oninput = (e) => {
  S.tree.filter = e.currentTarget.value;
  inspector(S).catch(toast);
};
$("#file-filter").onkeydown = (e) => {
  if (e.key === "Escape" && !e.isComposing) {
    e.preventDefault();
    e.stopPropagation();
    act("toggle-file-search").catch(toast);
  }
};
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action]");
  if (!el || el.disabled) return;
  e.preventDefault();
  act(el.dataset.action, el).catch(toast);
});
document.addEventListener("contextmenu", (e) => {
  const target = e.target.closest("[data-context]");
  if (!target || target.closest("[inert]")) return;
  e.preventDefault();
  const focus = target.contains(document.activeElement)
    ? document.activeElement
    : target.querySelector("button") || target;
  const point =
    e.button === 2 || e.ctrlKey ? { x: e.clientX, y: e.clientY } : undefined;
  openContextMenu(target, focus, point).catch(toast);
});
document.addEventListener("change", (e) => {
  if (e.target.id === "diff-scope") {
    const file = S.file,
      restore = document.activeElement === e.target;
    file.scope = e.target.value;
    render()
      .then(() => {
        if (
          restore &&
          S.file === file &&
          document.activeElement === document.body
        )
          $("#diff-scope")?.focus({ preventScroll: true });
      })
      .catch(toast);
  }
});
$("#dialog").addEventListener("click", (e) => {
  if (
    e.target === e.currentTarget &&
    !e.currentTarget.querySelector("form")?.inert
  ) {
    const r = e.currentTarget.getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      e.currentTarget.close();
  }
});
function divider(id, css, key, measure, min, max) {
  const prev = Number(getLocal(key));
  if (prev >= min && prev <= max)
    document.documentElement.style.setProperty(css, prev + "px");
  $(id).onpointerdown = (e) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const layout = handle.matches(".divider") ? $("#layout") : null;
    layout?.classList.add("resizing");
    const move = (e) => {
      const val = Math.round(Math.max(min, Math.min(max, measure(e))));
      document.documentElement.style.setProperty(css, val + "px");
      setLocal(key, val);
    };
    const done = () => {
      layout?.classList.remove("resizing");
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("lostpointercapture", done);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("lostpointercapture", done);
  };
}
async function boot() {
  for (const a of ["left", "right"])
    setPaneHidden(a, getLocal("hide-" + a) === "1");
  divider("#split-left", "--left", "leftSize", (e) => e.clientX, 165, 345);
  divider(
    "#split-right",
    "--right",
    "rightSize",
    (e) => innerWidth - e.clientX,
    235,
    530,
  );
  divider(
    "#term-resize",
    "--dock",
    "dockSize",
    (e) => innerHeight - e.clientY,
    110,
    550,
  );
  await Promise.all([
    listen("workspace-files-changed", ({ payload }) => {
      queueSignals([S.roots.find((r) => r.id === payload)?.space]);
      if (S.root?.id !== payload) return;
      if (document.hidden || !["changes", "files"].includes(S.panel)) {
        S.tree.pages.clear();
        return;
      }
      if (gitTimer) return;
      gitTimer = setTimeout(() => {
        gitTimer = null;
        if (S.root?.id === payload) refreshGit(true).catch(toast);
      }, 350);
    }),
    listen("term-ready", ({ payload }) => termModule?.paint(payload)),
    listen("workspace-named", async ({ payload }) => {
      queueSignals([S.roots.find((r) => r.id === payload.root)?.space]);
      await load();
      await render();
    }),
    listen("chat-changed", () => {
      if (rerenderTimer) return;
      rerenderTimer = setTimeout(async () => {
        rerenderTimer = null;
        try {
          const before = S.active.join(),
            active = await call("active");
          if (before !== active.join()) {
            await load();
            sidebar();
            tabs();
            composer();
          }
          if (S.screen === "chat" && S.chat) await chatView(renderToken);
          if (before !== S.active.join()) await refreshGit();
        } catch (e) {
          toast(e);
        }
      }, 70);
    }),
    listen("turn-finished", async ({ payload }) => {
      try {
        await drainQueue(payload);
        if (S.settings.sound && S.settings.sound !== "none")
          await call("sound", { name: S.settings.sound });
        if (S.settings.notifications === "on" && !document.hasFocus())
          await call("notification", {
            message: L("An agent has finished a turn.", "代理已完成一個回合。"),
          });
      } catch (e) {
        toast(e);
      }
    }),
    listen("menu-action", ({ payload }) => {
      if (payload === "edit-undo" || payload === "edit-redo") {
        const editor =
          document.activeElement?.closest(".prompt-editor")?.editor;
        const command = payload === "edit-redo" ? "redo" : "undo";
        if (editor) editor[command]();
        else document.execCommand(command);
        return;
      }
      if (payload === "check-updates") return void checkUpdates();
      if (
        document.querySelector("dialog[open]") &&
        !payload.startsWith("zoom-")
      )
        return;
      if (experience?.open() && !payload.startsWith("zoom-")) {
        if (payload === "search") $("#settings-search")?.focus();
        else if (payload === "preferences") settings().catch(toast);
        return;
      }
      act(payload).catch(toast);
    }),
  ]);
  await load();
  if (
    await startUpdates(S.settings.update_mode).catch((e) => {
      toast(e);
      return false;
    })
  )
    return;
  if (S.settings.zoom && Number(S.settings.zoom) !== 100)
    await changeZoom(Number(S.settings.zoom));
  let loc;
  try {
    loc = JSON.parse(S.settings.location || getLocal("location", "null"));
  } catch {}
  if (loc?.space && S.spaces.some((s) => s.id === loc.space))
    await navigate(loc.space, loc.root, loc.chat, false);
  else await render();
  if (S.settings.onboarding !== "1") (await getExperience()).guide();
  else refreshIdentity().catch(toast);
  await new Promise((r) =>
    requestAnimationFrame(() => requestAnimationFrame(r)),
  );
  const ready = await call("ready");
  if (ready?.recoveryIssue) toast(ready.recoveryIssue);
}
boot().catch((e) => {
  call("startup_error", { message: String(e) }).catch(() => {});
  document.querySelector("#view").textContent =
    "Could not open Eupalinos: " + e;
  toast(e);
});
setInterval(() => {
  if (!document.hidden && document.hasFocus()) queueSignals(visibleSignals());
}, 30000);
window.addEventListener("focus", () => {
  queueSignals(visibleSignals());
  if (experience?.open()) refreshIdentity(true).catch(toast);
  if (
    S.root &&
    !$("#dialog").open &&
    (S.panel !== "files" || (S.root.kind === "local" && !S.tree.pages.has("")))
  )
    refreshGit().catch(toast);
});

document.addEventListener("keydown", (e) => {
  if (e.isComposing) return;
  if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
    const target = e.target.closest?.("[data-context]");
    if (target && !target.closest("[inert]")) {
      e.preventDefault();
      if (!e.repeat) openContextMenu(target, e.target).catch(toast);
      return;
    }
  }
  if (e.metaKey && !e.altKey && ["-", "_", "=", "+", "0"].includes(e.key)) {
    e.preventDefault();
    act(
      e.key === "0"
        ? "zoom-reset"
        : ["-", "_"].includes(e.key)
          ? "zoom-out"
          : "zoom-in",
    ).catch(toast);
    return;
  }
  if (
    document.querySelector(".attachment-preview[open]") ||
    $("#model-picker")?.open ||
    $("#choice-menu")?.open ||
    experience?.key(e) ||
    experience?.open() ||
    $("#dialog").open ||
    $("#project-picker").open ||
    !e.metaKey
  )
    return;
  let a;
  const k = e.key.toLowerCase();
  if (k === "b") a = e.altKey ? "right" : "left";
  else if (k === "[") a = "back";
  else if (k === "]") a = "forward";
  else if (k === "h" && e.shiftKey) a = "home";
  else if (k === "e" && S.screen === "file" && S.file?.kind === "file")
    a = "edit-file";
  else if (k === "/") a = "help";
  if (a) {
    e.preventDefault();
    act(a).catch(toast);
  }
});
// Native HTML file drops must never navigate the entire WebView away from the app.
for (const type of ["dragover", "drop"]) {
  document.addEventListener(type, (e) => {
    if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
  });
}
