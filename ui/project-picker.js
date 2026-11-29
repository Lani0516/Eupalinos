import { choiceField } from "./choice-field.js";
import { open as choosePath } from "@tauri-apps/plugin-dialog";
import { $, call, esc, icon, toast } from "./common.js";
import { L, t } from "./locale.js";
import { repoPortrait } from "./identity.js";

const join = (path, name) => path.replace(/\/$/, "") + "/" + name;
const parent = (path) => path.slice(0, path.lastIndexOf("/")) || "/";
const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function item(action, value, glyph, title, detail = "") {
  return `<button type="button" class="picker-item" data-pick="${action}" data-value="${esc(value)}">${glyph}<span>${esc(title)}</span>${detail ? `<small title="${esc(detail)}">${esc(detail)}</small>` : ""}${icon("ChevronRight", 14)}</button>`;
}
function tool(action, glyph, label, attrs = "") {
  return `<button type="button" class="icon-button" data-pick="${action}" title="${esc(label)}" aria-label="${esc(label)}" ${attrs}>${icon(glyph, 16)}</button>`;
}
function search(placeholder) {
  return `<label class="picker-search">${icon("Search", 16)}<input type="search" id="picker-search" aria-label="${esc(placeholder)}" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false"></label>`;
}
function note(text) {
  return `<p class="picker-note">${esc(text)}</p>`;
}

export async function chooseLocalRepository() {
  const path = await choosePath({
    directory: true,
    multiple: false,
    title: L("Open a Git repository", "開啟 Git 儲存庫"),
  });
  return path ? (await call("repo_add", { path })).id : null;
}
export function openProjectPicker({
  location = "local",
  repos,
  repoPrefs,
  defaultHost,
  terminalModule,
  local,
  remote,
  localOnly = false,
  onClose,
}) {
  const d = $("#project-picker");
  if (d.open) return;
  if (onClose) d.addEventListener("close", onClose, { once: true });
  d.innerHTML = `<header>${choiceField({
    id: "picker-location",
    label: L("Project location", "專案位置"),
    value: location,
    items: [
      ["local", t("Local")],
      ["remote", L("Remote (SSH)", "遠端（SSH）")],
    ],
    leading: "Monitor",
    variant: "choice-inline",
  })}<h2 id="project-title">${t("Add project")}</h2>${tool("cancel", "X", t("Close"))}</header>
    <div class="picker-body"></div><div class="picker-error" role="alert" hidden></div>
    <footer><div class="picker-selection"></div><button type="button" data-pick="cancel">${t("Cancel")}</button><button type="button" data-pick="use" class="primary" hidden>${t("Add project")}${icon("CornerDownLeft", 14)}</button></footer>`;
  const body = d.querySelector(".picker-body"),
    error = d.querySelector(".picker-error"),
    source = d.querySelector("#picker-location"),
    selection = d.querySelector(".picker-selection"),
    use = d.querySelector('[data-pick="use"]');
  source.parentElement.hidden = localOnly;
  let version = 0,
    locked = false,
    step = "",
    host = "",
    connection = null,
    auth = null;
  let catalog = [],
    page = null,
    homePath = "",
    hidden = false,
    customName = null;
  const current = (n) => d.open && n === version;
  const setError = (e = "") => {
    error.textContent = t(e instanceof Error ? e.message : String(e));
    error.hidden = !e;
  };
  function updateUse() {
    use.disabled =
      locked ||
      !page ||
      body.hasAttribute("aria-busy") ||
      !!body.querySelector(".picker-entry:not([hidden])") ||
      !selection.querySelector("input")?.value.trim();
  }
  function lock(value) {
    locked = value;
    body.inert = value;
    source.disabled = value;
    for (const button of d.querySelectorAll('[data-pick="cancel"]'))
      button.disabled = value;
    updateUse();
  }
  function reset() {
    version++;
    body.removeAttribute("aria-busy");
    auth?.detach();
    auth = null;
    if (connection)
      call("term_cancel_picker", { id: connection.id }).catch(toast);
    connection = null;
    page = null;
    homePath = "";
    hidden = false;
    customName = null;
    selection.replaceChildren();
    use.hidden = true;
    setError();
  }
  function close() {
    if (locked) return;
    reset();
    d.close();
  }
  function filter(draw) {
    const input = body.querySelector("#picker-search");
    input.oninput = () => draw(input.value.trim());
    input.oninput();
    input.focus();
  }
  function localRepos() {
    step = "local";
    body.innerHTML = `<div class="project-sources">
      ${item("open", "", icon("FolderOpen"), L("Open project", "開啟本機專案"))}
      ${item("github", "", icon("Github"), L("Open GitHub project", "開啟 GitHub 專案"))}
      ${item("link", "", icon("Link2"), L("Clone from URL…", "從網址複製⋯"))}
      ${item("quick", "", icon("FolderPlus"), L("Quick start", "快速開始"))}</div>
      ${repos.length ? `<h3>${L("Recent projects", "最近專案")}</h3>${search(L("Find a repository…", "搜尋儲存庫⋯"))}` : ""}<div class="picker-list"></div>`;
    if (!repos.length) {
      body.querySelector('[data-pick="open"]').focus();
      return;
    }
    filter((q) => {
      body.querySelector(".picker-list").innerHTML =
        [...repos]
          .sort((a, b) => b.opened - a.opened)
          .filter((r) =>
            (r.name + " " + r.path).toLowerCase().includes(q.toLowerCase()),
          )
          .map((r) =>
            item("repo", r.id, repoPortrait(r, repoPrefs), r.name, r.path),
          )
          .join("") ||
        note(L("No matching repositories.", "沒有符合的儲存庫。"));
    });
  }
  const backLocal = () => tool("local", "ArrowLeft", t("Back"));
  function projectEntry(quick, value = "") {
    reset();
    step = quick ? "quick" : "link";
    const label = quick
      ? L("Project name", "專案名稱")
      : L("Repository URL", "儲存庫網址");
    body.innerHTML = `<div class="picker-path">${backLocal()}<h3>${quick ? L("Quick start", "快速開始") : L("Clone from URL", "從網址複製")}</h3></div>
      <form class="project-entry"><label>${label}<input required name="project" maxlength="${quick ? 100 : 2048}" placeholder="${quick ? L("My project", "我的專案") : "https://github.com/owner/repository"}" value="${esc(value)}" autocomplete="off" spellcheck="false"></label>
      <button class="primary" type="submit">${quick ? t("Create") : L("Clone project", "複製專案")}</button></form><p class="picker-note" role="status"></p>`;
    const form = body.querySelector("form"),
      input = form.elements.project;
    form.onsubmit = (e) => {
      e.preventDefault();
      if (input.value.trim())
        importProject(quick, input.value.trim()).catch(setError);
    };
    input.focus();
  }
  async function importProject(quick, value) {
    if (locked) return;
    lock(true);
    setError();
    const status = body.querySelector('[role="status"]');
    if (status)
      status.textContent = quick
        ? L("Creating project…", "正在建立專案⋯")
        : L("Cloning repository…", "正在複製儲存庫⋯");
    try {
      const result = await call(
        quick ? "project_quick" : "project_clone",
        quick ? { name: value } : { url: value },
      );
      await local(result.id);
      lock(false);
      close();
    } finally {
      lock(false);
      if (status) status.textContent = "";
    }
  }
  function githubRepos() {
    reset();
    step = "github";
    const generation = version;
    const label = L("Search GitHub repositories", "搜尋 GitHub 儲存庫");
    body.innerHTML = `<div class="picker-path">${backLocal()}<h3>${L("GitHub repositories", "GitHub 儲存庫")}</h3></div>${search(label)}
      <div class="picker-list"></div><p class="picker-note" role="status"></p>${item("link", "", icon("Link2"), L("Enter repository URL…", "輸入儲存庫網址⋯"))}`;
    const input = body.querySelector("input"),
      list = body.querySelector(".picker-list"),
      status = body.querySelector('[role="status"]');
    let items = [],
      page = 1,
      more = false,
      loading = false;
    function draw() {
      const q = input.value.trim().toLowerCase();
      list.innerHTML =
        items
          .filter((r) => r.name.toLowerCase().includes(q))
          .map((r) =>
            item(
              "clone",
              r.name,
              icon("FolderGit2"),
              r.name,
              r.private ? L("Private", "私人") : "",
            ),
          )
          .join("") || (loading ? "" : note(t("No matches.")));
      if (more && !loading)
        list.insertAdjacentHTML(
          "beforeend",
          item(
            "github-more",
            "",
            icon("Ellipsis"),
            L("Load more repositories", "載入更多儲存庫"),
          ),
        );
    }
    async function loadPage() {
      if (loading) return;
      loading = true;
      setError();
      status.textContent = L("Loading repositories…", "正在讀取儲存庫⋯");
      draw();
      try {
        const result = await call("github_repositories", { page });
        if (!current(generation)) return;
        items.push(...result.items);
        more = result.more;
        page++;
      } catch (e) {
        if (current(generation)) {
          setError(e);
          more = true;
        }
      } finally {
        if (current(generation)) {
          loading = false;
          status.textContent = "";
          draw();
        }
      }
    }
    list.onclick = (e) => {
      if (e.target.closest('[data-pick="github-more"]')) {
        e.stopPropagation();
        loadPage();
      }
    };
    input.oninput = draw;
    input.focus();
    loadPage();
  }
  async function hosts() {
    reset();
    const n = version;
    step = "hosts";
    body.innerHTML = `<h3>${L("Choose an SSH host", "選擇 SSH 主機")}</h3>${search(L("Find a host or enter user@host…", "搜尋主機或輸入 user@host⋯"))}<div class="picker-list"></div>`;
    const results = body.querySelector(".picker-list");
    let loading = true;
    catalog = [];
    const draw = (q) => {
      const matches = catalog.filter((h) =>
        h.alias.toLowerCase().includes(q.toLowerCase()),
      );
      let html = matches
        .map((h) =>
          item("host", h.alias, icon("SquareTerminal"), h.alias, h.source),
        )
        .join("");
      if (
        q &&
        !q.startsWith("-") &&
        /^[a-z\d._@:%[\]-]+$/i.test(q) &&
        !matches.some((h) => h.alias.toLowerCase() === q.toLowerCase())
      )
        html += item(
          "host",
          q,
          icon("ArrowRight"),
          L("Connect to ", "連線至 ") + q,
        );
      results.innerHTML =
        html ||
        note(
          loading
            ? L("Reading SSH configuration…", "正在讀取 SSH 設定⋯")
            : q
              ? L("No matching hosts.", "沒有符合的主機。")
              : L(
                  "No hosts found. Enter a destination above to connect.",
                  "找不到主機，請在上方輸入連線目的地。",
                ),
        );
    };
    filter(draw);
    try {
      const list = await call("remote_hosts");
      if (!current(n)) return;
      catalog = list;
    } catch (e) {
      if (!current(n)) return;
      setError(e);
    }
    if (defaultHost && !catalog.some((h) => h.alias === defaultHost))
      catalog.push({
        alias: defaultHost,
        source: L("Default destination", "預設目的地"),
      });
    loading = false;
    body.querySelector("#picker-search").oninput();
  }
  async function connect(destination) {
    reset();
    const n = version;
    host = destination;
    step = "connect";
    body.innerHTML = `<button class="picker-back" data-pick="hosts">${icon("ArrowLeft", 14)}${L("SSH hosts", "SSH 主機")}</button><h3>${esc(host)}</h3>
      <p class="picker-status" role="status">${icon("LoaderCircle", 16)}${L("Connecting with OpenSSH…", "正在透過 OpenSSH 連線⋯")}</p>
      <div id="picker-auth" class="term-mount" hidden></div><button class="secondary" data-pick="retry" hidden>${L("Try again", "再試一次")}</button>`;
    try {
      const handle = await call("term_new", { kind: "project-picker", host });
      if (!current(n)) {
        await call("term_cancel_picker", { id: handle.id });
        return;
      }
      connection = handle;
      const started = Date.now();
      while (current(n)) {
        const status = await call("remote_picker_status", { root: handle.id });
        if (!current(n)) return;
        if (status.connected) {
          auth?.detach();
          auth = null;
          await browse("");
          return;
        }
        if (!auth && (status.exit !== null || Date.now() - started > 400)) {
          const terminal = await terminalModule();
          if (!current(n)) return;
          const target = body.querySelector("#picker-auth");
          target.hidden = false;
          auth = terminal.createTerminalView();
          auth.mount(handle.id, target);
          body.querySelector(".picker-status").textContent = L(
            "Complete any OpenSSH prompts below.",
            "請在下方完成 OpenSSH 的驗證提示。",
          );
        }
        await auth?.paint(handle.id);
        if (!current(n)) return;
        if (status.exit !== null)
          throw Error(L("Could not connect to ", "無法連線至 ") + host);
        await later(240);
      }
    } catch (e) {
      if (!current(n)) return;
      body.querySelector(".picker-status").hidden = true;
      body.querySelector('[data-pick="retry"]').hidden = false;
      setError(e);
    }
  }
  function crumbs(path) {
    const atHome =
      homePath &&
      homePath !== "/" &&
      (path === homePath || path.startsWith(homePath + "/"));
    let full = atHome ? homePath : "";
    const crumb = (name, path) =>
      `<button type="button" data-pick="folder" data-value="${esc(path)}" title="${esc(path)}">${esc(name)}</button>`;
    return (
      (atHome ? crumb("~", homePath) : crumb("/", "/")) +
      path
        .slice(full.length)
        .split("/")
        .filter(Boolean)
        .map((part) => {
          full += "/" + part;
          return icon("ChevronRight", 12) + crumb(part, full);
        })
        .join("")
    );
  }
  function folders() {
    step = "folders";
    const path = page?.path;
    body.innerHTML = `<button class="picker-back" data-pick="hosts">${icon("ArrowLeft", 14)}${L("SSH hosts", "SSH 主機")}</button>
      <div class="picker-folder-heading"><h3>${L("Choose a folder", "選擇資料夾")}</h3><span>${icon("SquareTerminal", 14)}${esc(host)}</span></div>
      <div class="picker-path">${tool("up", "ArrowUp", L("Parent folder", "上一層資料夾"), !path || path === "/" ? "disabled" : "")}<nav aria-label="${L("Folder path", "資料夾路徑")}">${path ? crumbs(path) : ""}</nav>${tool("path", "Pencil", L("Go to path…", "前往路徑⋯"))}</div>
      <div class="picker-entry" hidden></div>
      <div class="picker-tools">${search(L("Filter folders…", "篩選資料夾⋯"))}${tool("hidden", "Eye", L("Show hidden folders", "顯示隱藏資料夾"), `aria-pressed="${hidden}"`)}<button class="compact" data-pick="new" ${path ? "" : "disabled"}>${icon("FolderPlus", 15)}${L("New folder", "新增資料夾")}</button></div>
      <div class="picker-list"></div>`;
    const nav = body.querySelector("nav");
    nav.scrollLeft = nav.scrollWidth;
    selection.innerHTML = path
      ? `<label>${L("Project name", "專案名稱")}<input id="picker-name" maxlength="100" value="${esc(customName ?? (path.split("/").pop() || host))}"></label>`
      : "";
    use.hidden = !path;
    const name = selection.querySelector("input");
    if (name) {
      updateUse();
      name.oninput = () => {
        customName = name.value;
        updateUse();
      };
    }
    filter((q) => {
      const list = body.querySelector(".picker-list");
      if (!page) {
        list.innerHTML = note(L("Reading folders…", "正在讀取資料夾⋯"));
        return;
      }
      const matches = page.folders.filter((f) =>
        f.toLowerCase().includes(q.toLowerCase()),
      );
      list.innerHTML =
        matches
          .map((f) => item("folder", join(path, f), icon("Folder"), f))
          .join("") ||
        note(
          q
            ? L("No matching folders.", "沒有符合的資料夾。")
            : L("No folders here.", "這裡沒有子資料夾。"),
        );
      if (page.next !== null)
        list.innerHTML += item(
          "more",
          "",
          icon("Ellipsis"),
          L("Load more folders", "載入更多資料夾"),
        );
    });
  }
  async function browse(
    path,
    { more = false, folder, showHidden = hidden } = {},
  ) {
    const n = ++version;
    const old = page;
    if (step !== "folders") folders();
    const query = more ? body.querySelector("#picker-search").value : "";
    const editingPath = !!body.querySelector(".picker-entry:not([hidden])");
    const creating = folder !== undefined;
    if (creating) lock(true);
    setError();
    body.setAttribute("aria-busy", "true");
    const list = body.querySelector(".picker-list");
    list.innerHTML = note(L("Reading folders…", "正在讀取資料夾⋯"));
    use.disabled = true;
    try {
      const result = await call(
        folder === undefined ? "remote_picker_list" : "remote_picker_mkdir",
        {
          root: connection.id,
          path,
          folder,
          hidden: showHidden,
          offset: more ? old.next : 0,
        },
      );
      if (!current(n)) return;
      if (more) result.folders = old.folders.concat(result.folders);
      if (!path) homePath = result.path;
      page = result;
      hidden = showHidden;
      folders();
      if (query) {
        const input = body.querySelector("#picker-search");
        input.value = query;
        input.oninput();
      }
    } catch (e) {
      if (!current(n)) return;
      folders();
      if (!page)
        body.querySelector(".picker-list").innerHTML = item(
          "home",
          "",
          icon("RefreshCw"),
          L("Retry home folder", "重新讀取家目錄"),
        );
      if (editingPath) entry(creating, creating ? folder : path);
      setError(e);
    } finally {
      if (current(n)) {
        body.removeAttribute("aria-busy");
        if (creating) {
          lock(false);
          (
            body.querySelector(".picker-entry:not([hidden]) input") ||
            body.querySelector("#picker-search")
          ).focus();
        } else updateUse();
      }
    }
  }
  function entry(create, value = create ? "" : page?.path || "/") {
    const box = body.querySelector(".picker-entry");
    box.hidden = false;
    updateUse();
    const label = create
      ? L("New folder name", "新資料夾名稱")
      : L("Absolute folder path", "資料夾絕對路徑");
    box.innerHTML = `<form><label>${label}<input name="entry" required autocomplete="off" spellcheck="false" value="${esc(value)}"></label><button class="compact" type="submit">${create ? L("Create folder", "建立資料夾") : L("Go", "前往")}</button></form>`;
    const input = box.querySelector("input");
    input.focus();
    input.select();
    box.querySelector("form").onsubmit = (e) => {
      e.preventDefault();
      if (body.hasAttribute("aria-busy")) return;
      browse(
        create ? page.path : input.value,
        create ? { folder: input.value } : {},
      );
    };
  }
  async function choose(action, value) {
    if (locked) return;
    switch (action) {
      case "cancel":
        return close();
      case "local":
        reset();
        return localRepos();
      case "link":
        return projectEntry(false, value);
      case "quick":
        return projectEntry(true);
      case "github":
        return githubRepos();
      case "clone":
        return importProject(false, value);
      case "hosts":
        return hosts();
      case "host":
        return connect(value);
      case "retry":
        return connect(host);
      case "folder":
        return browse(value);
      case "home":
        return browse("");
      case "more":
        return browse(page.path, { more: true });
      case "up":
        return browse(parent(page.path));
      case "hidden":
        return browse(page?.path || "", { showHidden: !hidden });
      case "path":
        return entry(false);
      case "new":
        return entry(true);
      case "open":
      case "repo": {
        lock(true);
        try {
          let id = value;
          if (action === "open") {
            id = await chooseLocalRepository();
            if (!id) return;
          }
          await local(id);
          lock(false);
          close();
        } finally {
          lock(false);
        }
        return;
      }
      case "use": {
        const name = selection.querySelector("input")?.value.trim();
        if (use.disabled || !name) return;
        lock(true);
        let result;
        try {
          result = await call("remote_picker_use", {
            root: connection.id,
            path: page.path,
            name,
          });
          connection = null;
        } finally {
          lock(false);
        }
        close();
        await remote(result);
      }
    }
  }
  d.onclick = (e) => {
    const target = e.target.closest("[data-pick]");
    if (target && !target.disabled)
      choose(target.dataset.pick, target.dataset.value).catch((e) =>
        d.open ? setError(e) : toast(e),
      );
    else if (e.target === d) {
      const r = d.getBoundingClientRect();
      if (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      )
        close();
    }
  };
  d.oncancel = (e) => {
    e.preventDefault();
    if (locked) return;
    const entry = body.querySelector(".picker-entry:not([hidden])");
    if (entry) {
      entry.hidden = true;
      body.querySelector("#picker-search")?.focus();
      updateUse();
    } else close();
  };
  d.onkeydown = (e) => {
    if (e.isComposing || locked) return;
    if (e.key === "Enter" && e.target.id === "picker-name") {
      e.preventDefault();
      use.click();
      return;
    }
    const input = body.querySelector("#picker-search");
    const rows = [
      ...body.querySelectorAll(
        e.target === input && step === "local"
          ? ".picker-list .picker-item"
          : ".picker-item",
      ),
    ];
    const i = rows.indexOf(e.target);
    if (e.target === input && e.key === "Enter") {
      e.preventDefault();
      rows[0]?.click();
    }
    if (e.target !== input && i < 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next =
        e.key === "ArrowDown" ? Math.min(i + 1, rows.length - 1) : i - 1;
      (rows[next] || input)?.focus();
    }
  };
  source.onchange = () => {
    if (locked) return;
    const isRemote = source.value === "remote";
    source.querySelector(".choice-leading").innerHTML = icon(
      isRemote ? "SquareTerminal" : "Monitor",
    );
    if (isRemote) hosts();
    else {
      reset();
      localRepos();
    }
  };
  d.showModal();
  source.onchange();
}
