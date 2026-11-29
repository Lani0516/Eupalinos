import {
  button,
  call,
  choices,
  esc,
  formDialog,
  icon,
  modal,
} from "./common.js";
import { bindModelField, modelField, newChoice } from "./model-choice.js";
import { L, t } from "./locale.js";

function selector(name, label, options, selected, glyph = "") {
  return `<span class="workspace-select">${glyph && icon(glyph, 15)}<span class="choice-caption" aria-hidden="true">${esc(options[selected])}</span>${icon("ChevronDown", 13)}<select name="${name}" aria-label="${label}">${choices(options, selected)}</select></span>`;
}

export function openWorkspaceForm({
  repos,
  repoId,
  attachBranch,
  state,
  manageModels,
  commandEnter,
  prefixFor,
  baseFor,
  create,
  enter,
}) {
  const attaching = attachBranch !== undefined;
  const repoSelect = selector(
    "repo",
    t("Repository"),
    Object.fromEntries(repos.map((r) => [r.id, r.name])),
    repoId,
    attaching ? "FolderGit2" : "",
  );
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
    <section id="base-picker" role="dialog" aria-label="${choose}" hidden>
      <div class="ref-heading"><strong>${choose}</strong><button type="button" class="icon-button ref-close" aria-label="${t("Close")}">${icon("X", 15)}</button></div>
      <label class="branch-search">${icon("Search", 15)}<input type="search" aria-label="${find}" placeholder="${find}" autocomplete="off" spellcheck="false"></label>
      <div class="ref-tabs" role="tablist" aria-label="${baseLabel}"><button type="button" role="tab" data-ref-tab="branches" id="ref-branches" aria-controls="ref-results">${branches}</button><button type="button" role="tab" data-ref-tab="tags" id="ref-tags" aria-controls="ref-results">${tags}</button></div>
      <div class="branch-results" id="ref-results" role="tabpanel"></div>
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
        `<div class="workspace-form"><label class="workspace-repo">${t("Repository")}${repoSelect}</label>${branchControl}${problem}<label class="workspace-agent">${t("Agent")}${agentSelect}</label></div>`,
        submitWorkspace,
        "Add repository",
      )
    : formDialog(
        `<header class="workspace-bar"><span id="dialog-title" hidden>${t("New workspace")}</span>${repoSelect}${branchControl}<span class="spacer"></span>${button("dismiss", "X", "Close")}</header>
      <div class="dialog-body workspace-compose-body">${problem}<textarea name="draft" aria-label="${L("First message", "第一則訊息")}" placeholder="${L("What do you want to work on?", "你想做什麼？")}" autofocus></textarea></div>
      <p class="dialog-error" role="alert" hidden></p><footer class="workspace-actions">${agentSelect}<span class="spacer"></span><button class="primary" type="submit" title="${t("Create workspace")} (${shortcut})"><span>${t("Create")}</span>${commandEnter ? icon("Command", 12) : ""}${icon("CornerDownLeft", 14)}</button></footer>`,
        submitWorkspace,
      );
  const form = d.querySelector("form");
  const selection = bindModelField(form, initial, state, manageModels);
  const { repo, branch, base, draft } = form.elements;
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
    revision = 0;

  async function submitWorkspace({ draft, ...values }) {
    const caption = submit.querySelector("span") || submit,
      idle = caption.textContent;
    caption.textContent = attaching
      ? L("Adding…", "正在加入⋯")
      : L("Creating…", "正在建立⋯");
    values.branch =
      branch.value.trim() || (attaching ? branch.placeholder : "");
    if (!attaching) values.agentNaming = true;
    const options = selection();
    closePicker();
    let result;
    try {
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
    await enter(result, values.repo, draft, options);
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
    const rows = [];
    for (const ref of items) {
      // Sorting gives the selected ref, then the default, priority among equivalent starts.
      if (!ref.tag && ref.oid) {
        const key = `${ref.label}\0${ref.oid}`;
        if (shown.has(key)) continue;
        shown.add(key);
      }
      const note = [];
      if (!ref.tag && commitsByName.get(ref.label) === null)
        note.push(ref.remote || L("Local", "本機"));
      if (ref.value === defaultRef) note.push(L("default", "預設"));
      const selected = ref.value === base.value;
      rows.push(
        `<button type="button" data-ref="${esc(ref.value)}" title="${esc(ref.short || ref.label)}" aria-pressed="${selected}"><span>${selected ? icon("Check", 14) : ""}</span><span class="ref-name">${esc(ref.label)}</span>${note.length ? `<small>${esc(note.join(" · "))}</small>` : ""}</button>`,
      );
    }
    results.innerHTML =
      rows.join("") || `<p role="status">${t("No matches.")}</p>`;
    for (const b of tabs) {
      const on = b.dataset.refTab === tab;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      if (on) results.setAttribute("aria-labelledby", b.id);
    }
    search.placeholder = tab === "tags" ? L("Find a tag…", "搜尋標籤⋯") : find;
    search.setAttribute("aria-label", search.placeholder);
  }
  function position() {
    if (picker.hidden) return;
    const anchor = trigger.getBoundingClientRect(),
      width = Math.min(330, innerWidth - 24);
    picker.style.width = width + "px";
    picker.style.left =
      Math.max(12, Math.min(anchor.left, innerWidth - width - 12)) + "px";
    const top = Math.max(8, Math.min(anchor.bottom + 5, innerHeight - 210));
    picker.style.top = top + "px";
    picker.style.maxHeight = Math.max(120, innerHeight - top - 12) + "px";
  }
  function closePicker(restore = false) {
    picker.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (restore) trigger.focus();
  }
  function openPicker() {
    picker.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    tab = refs.find((r) => r.value === base.value)?.tag ? "tags" : "branches";
    search.value = "";
    draw();
    position();
    search.focus();
  }
  async function loadBranches() {
    const n = ++revision,
      id = repo.value;
    closePicker();
    refs = [];
    error.hidden = true;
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
      submit.disabled = trigger.disabled = false;
    } catch (e) {
      if (n !== revision || !form.isConnected || !d.open) return;
      error.querySelector("span").textContent = t(String(e));
      error.hidden = false;
    }
  }
  form.addEventListener("change", (e) => {
    const s = e.target;
    if (s.tagName !== "SELECT") return;
    s.parentElement.querySelector(".choice-caption").textContent =
      s.selectedOptions[0].textContent;
    if (s === repo) loadBranches();
  });
  trigger.onclick = () => (picker.hidden ? openPicker() : closePicker(true));
  picker.querySelector(".ref-close").onclick = () => closePicker(true);
  error.querySelector("button").onclick = loadBranches;
  search.oninput = draw;
  for (const b of tabs)
    b.onclick = () => {
      tab = b.dataset.refTab;
      draw();
      search.focus();
    };
  results.onclick = (e) => {
    const b = e.target.closest("[data-ref]");
    if (b) {
      select(refs.find((r) => r.value === b.dataset.ref));
      closePicker(true);
    }
  };
  picker.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closePicker(true);
      return;
    }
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
    const rows = [...results.querySelectorAll("button")];
    if (e.key === "Enter" && e.target === search) {
      e.preventDefault();
      rows[0]?.click();
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const i = rows.indexOf(e.target);
      (
        rows[
          e.key === "ArrowDown"
            ? Math.min(i + 1, rows.length - 1)
            : i < 0
              ? rows.length - 1
              : i - 1
        ] || search
      ).focus();
    }
  };
  form.addEventListener("focusin", (e) => {
    if (!picker.hidden && !e.target.closest(".workspace-base")) closePicker();
  });
  function outside(e) {
    if (
      !picker.hidden &&
      !picker.contains(e.target) &&
      !trigger.contains(e.target)
    )
      closePicker();
  }
  d.addEventListener("pointerdown", outside);
  window.addEventListener("resize", position);
  function dispose() {
    if (form.isConnected && (d.open || d.dataset.editingPresets)) return;
    window.removeEventListener("resize", position);
    d.removeEventListener("pointerdown", outside);
    d.removeEventListener("close", dispose);
  }
  d.addEventListener("close", dispose);
  if (draft)
    draft.onkeydown = (e) => {
      if (
        e.key !== "Enter" ||
        e.shiftKey ||
        e.altKey ||
        e.isComposing ||
        e.keyCode === 229 ||
        (commandEnter && !e.metaKey && !e.ctrlKey)
      )
        return;
      e.preventDefault();
      if (!e.repeat && !submit.disabled) form.requestSubmit(submit);
    };
  loadBranches();
}
