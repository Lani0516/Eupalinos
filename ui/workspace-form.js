import { button, call, esc, formDialog, icon, modal, toast } from "./common.js";
import { L, t } from "./locale.js";

import { repoPortrait } from "./identity.js";
import {
  choiceRow,
  closePicker,
  listKeys,
  searchField,
  showPicker,
} from "./picker.js";
import { bindModelField, modelField, newChoice } from "./model-choice.js";
import {
  bindAttachmentInput,
  createAttachments,
  paintAttachments,
} from "./attachments.js";
import { mountPromptEditor, promptMarkup } from "./prompt-editor.js";

export function openWorkspaceForm({
  repos,
  repoId,
  attachBranch,
  state,
  manageModels,
  startFrom,
  repoPrefs,
  addRepository,
  commandEnter,
  prefixFor,
  baseFor,
  create,
  enter,
}) {
  const attaching = attachBranch !== undefined;
  const repoSelect = `<input type="hidden" name="repo" value="${esc(repoId)}"><button type="button" class="workspace-select project-trigger" aria-label="${t("Repository")}" aria-haspopup="dialog" aria-controls="repo-picker" aria-expanded="false"></button>
    <section class="choice-panel" id="repo-picker" role="dialog" aria-label="${t("Repository")}" hidden>${searchField(L("Search projects…", "搜尋專案⋯"))}<div class="choice-list"></div><div class="choice-actions"><button type="button" class="choice-row add-repository">${icon("FolderPlus")}${t("Add project")}</button></div></section>`;
  const initial = newChoice(state.settings);
  const agentSelect = modelField(initial);
  const baseLabel = t("Start from"),
    branches = L("Branches", "分支"),
    tags = L("Tags", "標籤");
  const choose = L("Start from a branch or tag", "選擇起始分支或標籤"),
    find = L("Find a branch…", "搜尋分支⋯");
  const auto = L("Let the agent name it", "由 agent 命名");
  const branchControl = `<div class="workspace-base">
    <button type="button" class="base-trigger branch-options" aria-haspopup="dialog" aria-expanded="false" aria-controls="base-picker" aria-label="${choose}" disabled>${icon("GitBranch")}<strong>…</strong>${icon("ChevronDown", 12)}</button>
    <input type="hidden" name="base">
    <section id="base-picker" class="choice-panel" role="dialog" aria-label="${choose}" hidden>
      ${searchField(find, "branch-search")}
      <div class="ref-tabs" role="tablist" aria-label="${baseLabel}"><button type="button" role="tab" data-ref-tab="branches" id="ref-branches" aria-controls="ref-results">${branches}</button><button type="button" role="tab" data-ref-tab="tags" id="ref-tags" aria-controls="ref-results">${tags}</button></div>
      <div class="branch-results choice-list" id="ref-results" role="tabpanel"></div>
      <details class="ref-overrides"><summary>${icon("ChevronRight", 13)}${L("Workspace options", "工作區選項")}</summary>
        ${attaching ? "" : `<label>${t("Workspace name")}<input name="name" maxlength="100" placeholder="${auto}" autocomplete="off"></label>`}
        <label>${L("New branch name", "新分支名稱")}<input name="branch" placeholder="${auto}" autocomplete="off" spellcheck="false"></label>
      </details>
    </section></div>`;
  const problem = `<div class="branch-error" role="alert" hidden><span></span> <button type="button">${t("Refresh")}</button></div>`;
  const shortcut = commandEnter ? "⌘↵" : "↵";
  const d = attaching
    ? modal(
        "Add repository to workspace",
        `<div class="workspace-form"><div class="workspace-repo"><span>${t("Repository")}</span>${repoSelect}</div>${branchControl}${problem}<div class="workspace-agent"><span>${t("Agent")}</span>${agentSelect}</div></div>`,
        submitWorkspace,
        "Add repository",
      )
    : formDialog(
        `<header class="workspace-bar"><span id="dialog-title" hidden>${t("New workspace")}</span>${repoSelect}${branchControl}<span class="spacer"></span>${button("dismiss", "X", "Close")}</header>
      <div class="dialog-body workspace-compose-body">${problem}${promptMarkup({ id: "workspace-prompt", name: "draft", label: L("First message", "第一則訊息"), placeholder: L("What do you want to work on?", "你想做什麼？") })}<div class="attachments" hidden></div></div>
      <p class="dialog-error" role="alert" hidden></p><footer class="workspace-actions">${agentSelect}<span class="spacer"></span><span class="workspace-paste-hint">${L("Paste images or drop files", "可貼上圖片或拖入檔案")}</span><button type="button" class="icon-button workspace-attach" aria-label="${t("Add attachment")}" title="${t("Add attachment")}">${icon("Plus", 18)}</button><button class="primary" type="submit" title="${t("Create workspace")} (${shortcut})"><span>${t("Create")}</span>${commandEnter ? icon("Command", 12) : ""}${icon("CornerDownLeft", 14)}</button></footer>`,
        submitWorkspace,
      );
  const form = d.querySelector("form");
  const selection = bindModelField(form, initial, state, manageModels);
  const { repo, branch, base } = form.elements;
  const draft = form.querySelector('[name="draft"]');
  let attachments;
  const repoTrigger = form.querySelector(".project-trigger"),
    repoPanel = form.querySelector("#repo-picker");
  const repoSearch = repoPanel.querySelector("input"),
    repoList = repoPanel.querySelector(".choice-list");
  function paintRepo() {
    const item = repos.find((r) => r.id === repo.value);
    repoTrigger.innerHTML = `${repoPortrait(item, repoPrefs)}<span class="choice-caption">${esc(item.name)}</span>${icon("ChevronDown", 13)}`;
    repoTrigger.title = item.path;
    repoTrigger.setAttribute("aria-label", t("Repository") + " · " + item.name);
  }
  function paintRepoList() {
    const q = repoSearch.value.trim().toLocaleLowerCase();
    repoList.innerHTML =
      repos
        .filter((r) => (r.name + " " + r.path).toLocaleLowerCase().includes(q))
        .map((r) =>
          choiceRow(`data-repository="${esc(r.id)}"`, r.name, {
            mark: repoPortrait(r, repoPrefs),
            checked: r.id === repo.value,
            title: r.path,
            detail: repos.some(
              (other) => other.id !== r.id && other.name === r.name,
            )
              ? r.path
              : "",
          }),
        )
        .join("") || `<p role="status">${t("No matches.")}</p>`;
  }
  function chooseRepo(id) {
    closePicker(true);
    if (repo.value === id) return;
    repo.value = id;
    paintRepo();
    loadBranches();
  }
  paintRepo();
  repoTrigger.onclick = () => {
    repoSearch.value = "";
    paintRepoList();
    showPicker(repoTrigger, repoPanel);
  };
  repoSearch.oninput = paintRepoList;
  repoList.onclick = (e) => {
    const b = e.target.closest("[data-repository]");
    if (b) chooseRepo(b.dataset.repository);
  };
  repoPanel.onkeydown = (e) =>
    listKeys(e, repoSearch, [...repoPanel.querySelectorAll("button")]);
  repoPanel.querySelector(".add-repository").onclick = async () => {
    closePicker(true);
    try {
      const item = await addRepository();
      if (!item || !form.isConnected || !d.open) return;
      if (!repos.some((r) => r.id === item.id)) repos.push(item);
      chooseRepo(item.id);
    } catch (e) {
      toast(e);
    }
  };
  const trigger = form.querySelector(".base-trigger"),
    picker = form.querySelector("#base-picker"),
    search = picker.querySelector('[type="search"]');
  const results = picker.querySelector(".branch-results"),
    tabs = [...picker.querySelectorAll("[data-ref-tab]")],
    overrides = picker.querySelector("details");
  const error = form.querySelector(".branch-error"),
    submit = form.querySelector("[type=submit]");
  let refs = [],
    defaultRef = "",
    tab = "branches",
    visibleCount = 80,
    revision = 0;
  let chooseRefOnLoad = startFrom;
  let branchesReady = false;
  function ready() {
    submit.disabled = !branchesReady || !!attachments?.pending;
  }
  if (draft) {
    attachments = createAttachments({
      editor: () => draft.editor,
      refresh() {
        if (!form.isConnected) return;
        paintAttachments(
          form.querySelector(".attachments"),
          attachments,
          "workspace-attachments",
        );
        ready();
        form.querySelector(".workspace-paste-hint").hidden =
          attachments.clips.length > 0;
      },
    });
    mountPromptEditor(draft, {
      change: (_value, active) => attachments.reconcile(active),
      preview: (clip) => attachments.preview(clip),
    });
    bindAttachmentInput(
      draft,
      form.querySelector(".workspace-compose-body"),
      attachments,
      () => state.settings.long_paste !== "off",
    );
    form.querySelector(".workspace-attach").onclick = () => attachments.pick();
    draft.focus();
  }

  async function submitWorkspace(values) {
    const caption = submit.querySelector("span") || submit,
      idle = caption.textContent;
    caption.textContent = attaching
      ? L("Adding…", "正在加入⋯")
      : L("Creating…", "正在建立⋯");
    values.branch =
      branch.value.trim() || (attaching ? branch.placeholder : "");
    if (!attaching) values.agentNaming = true;
    closePicker();
    let result, options;
    try {
      options = await selection();
      result = await create({ ...values, options });
    } catch (e) {
      if (
        String(e).includes(`a branch named '${values.branch}' already exists`)
      ) {
        requestAnimationFrame(() => {
          if (d.open && form.isConnected) {
            openPicker();
            overrides.open = true;
            branch.focus();
            branch.select();
          }
        });
        throw Error(
          L(
            `The branch “${values.branch}” already exists.`,
            `分支「${values.branch}」已存在。`,
          ),
        );
      }
      throw e;
    } finally {
      caption.textContent = idle;
    }
    if (form.isConnected) d.close();
    await enter(
      result,
      values.repo,
      draft?.value || "",
      options,
      attachments?.clips || [],
    );
    for (const clip of attachments?.clips || []) delete clip.bytes;
  }
  function select(ref) {
    base.value = ref.value;
    trigger.querySelector("strong").textContent = ref.label;
    trigger.title = baseLabel + " · " + (ref.short || ref.label);
  }
  function draw() {
    const q = search.value.trim().toLowerCase();
    const commitsByName = new Map();
    for (const ref of refs) {
      if (ref.tag || !ref.oid) continue;
      const previous = commitsByName.get(ref.label);
      commitsByName.set(
        ref.label,
        previous === undefined || previous === ref.oid ? ref.oid : null,
      );
    }
    const items = refs.filter(
      (r) =>
        r.tag === (tab === "tags") &&
        [r.label, r.short, r.refname].some((name) =>
          name?.toLowerCase().includes(q),
        ),
    );
    items.sort(
      (a, b) =>
        Number(b.value === base.value) - Number(a.value === base.value) ||
        Number(b.value === defaultRef) - Number(a.value === defaultRef),
    );
    const shown = new Set();
    // Sorting gives the selected ref, then the default, priority among equivalent starts.
    const uniqueItems = items.filter((ref) => {
      if (ref.tag || !ref.oid) return true;
      const key = `${ref.label}\0${ref.oid}`;
      if (shown.has(key)) return false;
      shown.add(key);
      return true;
    });
    const rows = uniqueItems.slice(0, visibleCount).map((ref) => {
      const note = [];
      if (!ref.tag && commitsByName.get(ref.label) === null)
        note.push(ref.remote || L("Local", "本機"));
      if (ref.value === defaultRef) note.push(L("default", "預設"));
      const selected = ref.value === base.value;
      return `<button type="button" class="choice-row" data-ref="${esc(ref.value)}" title="${esc(ref.short || ref.label)}" aria-pressed="${selected}"><span>${selected ? icon("Check", 14) : ""}</span><span class="choice-label ref-name">${esc(ref.label)}</span>${note.length ? `<small>${esc(note.join(" · "))}</small>` : ""}</button>`;
    });
    results.innerHTML =
      rows.join("") || `<p role="status">${t("No matches.")}</p>`;
    if (uniqueItems.length > visibleCount)
      results.insertAdjacentHTML(
        "beforeend",
        `<button type="button" class="choice-row" data-more-refs>${icon("Ellipsis", 14)}${L("Show more", "顯示更多")}<small>${visibleCount} / ${uniqueItems.length}</small></button>`,
      );
    for (const b of tabs) {
      const on = b.dataset.refTab === tab;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      if (on) results.setAttribute("aria-labelledby", b.id);
    }
    search.placeholder = tab === "tags" ? L("Find a tag…", "搜尋標籤⋯") : find;
    search.setAttribute("aria-label", search.placeholder);
  }
  function openPicker() {
    tab = refs.find((r) => r.value === base.value)?.tag ? "tags" : "branches";
    search.value = "";
    visibleCount = 80;
    draw();
    showPicker(trigger, picker);
  }
  async function loadBranches() {
    const n = ++revision,
      id = repo.value;
    closePicker();
    refs = [];
    error.hidden = true;
    branchesReady = false;
    submit.disabled = trigger.disabled = true;
    select({ value: "", label: "…" });
    try {
      const data = await call("branches", { repo: id });
      if (n !== revision || !form.isConnected || !d.open) return;
      refs = data.refs;
      const match = (name) =>
        name &&
        (refs.find((r) => r.refname === name) ||
          refs.find(
            (r) =>
              r.short === name || (!r.tag && !r.remote && r.label === name),
          ) ||
          refs.find((r) => r.refname === `refs/remotes/${name}`) ||
          refs.find((r) => r.remote === "origin" && r.label === name));
      defaultRef = match(data.base)?.value || data.base;
      const projectBase = match(data.rules.base)?.value;
      const preferred = baseFor(id, projectBase) || data.base;
      const initial = match(preferred) || {
        value: preferred,
        label: preferred,
        tag: false,
      };
      if (!refs.includes(initial)) refs.unshift(initial);
      select(initial);
      if (attaching)
        branch.placeholder =
          (prefixFor(id, data.rules.prefixes[0]) || "") + attachBranch;
      branchesReady = true;
      trigger.disabled = false;
      ready();
      if (chooseRefOnLoad) {
        chooseRefOnLoad = false;
        if (document.activeElement === draft && !draft.value) openPicker();
      }
    } catch (e) {
      if (n !== revision || !form.isConnected || !d.open) return;
      error.querySelector("span").textContent = t(String(e));
      error.hidden = false;
    }
  }
  trigger.onclick = () => (picker.hidden ? openPicker() : closePicker(true));
  error.querySelector("button").onclick = loadBranches;
  search.oninput = () => {
    visibleCount = 80;
    draw();
  };
  for (const b of tabs)
    b.onclick = () => {
      tab = b.dataset.refTab;
      visibleCount = 80;
      draw();
      search.focus();
    };
  results.onclick = (e) => {
    if (e.target.closest("[data-more-refs]")) {
      const start = visibleCount;
      visibleCount += 80;
      draw();
      results.querySelectorAll("[data-ref]")[start]?.focus();
      return;
    }
    const b = e.target.closest("[data-ref]");
    if (b) {
      select(refs.find((r) => r.value === b.dataset.ref));
      closePicker(true);
    }
  };
  picker.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.target.closest(".ref-overrides")) return;
    if (
      ["ArrowLeft", "ArrowRight"].includes(e.key) &&
      e.target.matches("[role=tab]")
    ) {
      e.preventDefault();
      tab = tab === "tags" ? "branches" : "tags";
      draw();
      tabs.find((b) => b.dataset.refTab === tab).focus();
      return;
    }
    listKeys(e, search, [...results.querySelectorAll("button")]);
  };
  if (draft)
    draft.onkeydown = (e) => {
      if (
        e.key !== "Enter" ||
        e.shiftKey ||
        e.altKey ||
        e.isComposing ||
        draft.editor.composing ||
        e.keyCode === 229 ||
        (commandEnter && !e.metaKey && !e.ctrlKey)
      )
        return;
      e.preventDefault();
      if (!e.repeat && !submit.disabled) form.requestSubmit(submit);
    };
  loadBranches();
}
