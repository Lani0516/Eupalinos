import { choiceField } from "./choice-field.js";
import { agentLogo, esc, icon, providers, toast } from "./common.js";
import { bindModelDrag, grip, movePreset } from "./model-order.js";
import { L, t } from "./locale.js";
import { catalog, modelInfo, validModelId } from "./model-catalog.js";
import {
  effortName,
  optionSummary,
  presets,
  speedName,
  titleFor,
} from "./model-choice.js";

const action = (name, glyph, label, disabled = false) =>
  `<button type="button" data-edit="${name}" aria-label="${label}" title="${label}" ${disabled ? "disabled" : ""}>${icon(glyph, 15)}</button>`;

export function mountModelPresets(root, state, update) {
  let selected = presets(state.settings)[0]?.id;
  let provider =
    presets(state.settings)[0]?.provider || state.settings.provider || "codex";
  let query = "",
    revision = 0,
    addAt = null;
  const entries = new Map(),
    errors = new Map();
  const rows = () => presets(state.settings);
  const title = (p) => titleFor(p.model, p.provider);
  root.innerHTML = `<p class="pref-note">${L("Drag a model into the list or click to add it. The first preset starts new chats and workspaces.", "將模型拖曳到上方或點選加入。第一個預設會用於新聊天與工作區。")}</p><div class="preset-slots" aria-label="${L("Ordered model presets", "模型預設順序")}"></div><div class="preset-editor"></div>
    <div class="preset-library"><div class="preset-library-head"><h2>${L("Available models", "可加入的模型")}</h2>${action("refresh", "RefreshCw", t("Refresh"))}</div><div class="preset-providers"></div>
    <label class="model-search">${icon("Search", 15)}<input type="search" placeholder="${L("Search models or enter an ID", "搜尋模型或輸入 ID")}" aria-label="${L("Search models or enter an ID", "搜尋模型或輸入 ID")}" spellcheck="false" autocomplete="off"></label><div class="preset-catalog"></div></div>`;
  const slots = root.querySelector(".preset-slots"),
    editor = root.querySelector(".preset-editor");
  const search = root.querySelector("input");
  function paintSlots() {
    const all = rows();
    if (!all.some((p) => p.id === selected)) selected = all[0]?.id;
    const cells = all.map(
      (p, i) =>
        `<button type="button" class="preset-slot" data-slot="${i}" data-preset-id="${esc(p.id)}" aria-pressed="${selected === p.id}" title="${esc(p.model)}"><span class="preset-slot-head">${agentLogo(p.provider)}${i === 0 ? `<small>${t("Default")}</small>` : ""}${grip()}</span><strong>${esc(title(p))}</strong><small>${esc(optionSummary(p) || t("CLI default"))}</small></button>`,
    );
    for (let i = all.length; i < Math.max(5, all.length + 1); ++i) {
      if (i === all.length)
        cells.push(
          `<button type="button" class="preset-slot preset-empty" data-slot="${i}" data-edit="add">${icon("Plus", 15)}${L("Add model", "加入模型")}</button>`,
        );
      else
        cells.push(
          `<div class="preset-slot preset-empty" data-slot="${i}" aria-hidden="true"></div>`,
        );
    }
    slots.innerHTML = cells.join("");
    paintEditor();
  }
  function selectField(key, label, values, current, format) {
    const items = ["", ...values].map((value) => [value, format(value)]);
    if (current && !values.includes(current))
      items.push([
        current,
        format(current) + " · " + L("Unavailable", "無法使用"),
        true,
      ]);
    return `<label>${label}${choiceField({ option: key, label, value: current, items, disabled: items.length <= 1 })}</label>`;
  }
  function paintEditor() {
    const all = rows(),
      i = all.findIndex((p) => p.id === selected),
      p = all[i];
    if (!p) {
      editor.innerHTML = "";
      return;
    }
    const model = modelInfo(entries.get(p.provider) || [], p.model);
    editor.innerHTML = `<div class="preset-edit-head"><strong>${esc(title(p))}</strong><span class="spacer"></span>${action("earlier", "ArrowLeft", L("Move earlier", "向前移動"), i === 0)}${action("later", "ArrowRight", L("Move later", "向後移動"), i === all.length - 1)}${action("remove", "Trash2", L("Remove preset", "移除預設"))}</div><div class="preset-fields">${selectField("effort", L("Effort", "推理強度"), model?.efforts || [], p.effort, effortName)}${selectField("speed", L("Speed", "速度"), model?.speeds || [], p.speed, speedName)}</div>
    ${p.provider === "claude" && model?.speeds.includes("fast") ? `<small class="preset-note">${L("Claude Fast uses usage credits and requires account access.", "Claude Fast 需要帳號權限，並會使用額外點數。")}</small>` : ""}`;
  }
  function paintCatalog() {
    root.querySelector(".preset-providers").innerHTML = Object.entries(
      providers,
    )
      .map(
        ([id, name]) =>
          `<button type="button" data-source="${id}" aria-pressed="${provider === id}">${agentLogo(id)}${esc(name)}</button>`,
      )
      .join("");
    const q = query.trim();
    const list = entries.get(provider) || [];
    const normalize = (s) => s.toLowerCase().replace(/[\s._-]+/g, "");
    const options = list.filter((m) =>
      normalize(m.label + m.id).includes(normalize(q)),
    );
    if (validModelId(q) && !modelInfo(list, q))
      options.push({ id: q, label: q });
    const problem = errors.get(provider);
    const pending = !entries.has(provider) && !problem;
    root.querySelector(".preset-catalog").innerHTML =
      (problem
        ? `<p role="status" title="${esc(problem)}">${L("Couldn’t load this CLI’s models. Enter an ID or refresh.", "無法讀取此 CLI 的模型清單。可輸入模型 ID 或重新整理。")}</p>`
        : "") +
      (pending
        ? `<p role="status">${L("Loading models…", "正在載入模型⋯")}</p>`
        : "") +
      options
        .map(
          (m) =>
            `<button type="button" data-add-model="${esc(m.id)}" title="${esc(m.id)}" aria-label="${esc(L("Add ", "加入 ") + m.label)}">${grip()}<span>${esc(m.label)}</span>${rows().some((p) => p.provider === provider && p.model === m.id) ? icon("Check", 14) : ""}${icon("Plus", 14)}</button>`,
        )
        .join("") +
      (!pending && !problem && !options.length
        ? `<p>${q ? t("No matches.") : L("Enter a model ID above.", "請在上方輸入模型 ID。")}</p>`
        : "");
  }
  async function load(refresh = false) {
    const version = ++revision;
    const preset = rows().find((p) => p.id === selected);
    const selectedInfo = () =>
      preset && modelInfo(entries.get(preset.provider) || [], preset.model);
    const previous = JSON.stringify(selectedInfo());
    const ids = new Set([provider, preset?.provider].filter(Boolean));
    await Promise.all(
      [...ids].map(async (id) => {
        try {
          const list = await catalog(id, state.settings, {
            refresh,
            model: preset?.provider === id ? preset.model : null,
          });
          if (version !== revision || !root.isConnected) return;
          entries.set(id, list);
          errors.delete(id);
        } catch (e) {
          if (version !== revision || !root.isConnected) return;
          entries.delete(id);
          errors.set(id, String(e));
        }
      }),
    );
    if (version === revision && root.isConnected) {
      paintCatalog();
      // A background refresh with identical capabilities should keep an open field anchored.
      if (JSON.stringify(selectedInfo()) !== previous) paintEditor();
    }
  }
  async function edit(transform, focus) {
    try {
      await update(transform);
      if (!root.isConnected) return;
      paintSlots();
      paintCatalog();
      if (focus) root.querySelector(focus)?.focus({ preventScroll: true });
    } catch (e) {
      toast(e);
      if (root.isConnected) paintSlots();
    }
  }
  function add(model, index) {
    const id = crypto.randomUUID(),
      p = { id, provider, model, effort: "", speed: "" };
    selected = id;
    addAt = null;
    return edit((all) => {
      all.splice(Math.min(index ?? all.length, all.length), 0, p);
    }, `[data-preset-id="${id}"]`).then(() => {
      if (
        root.isConnected &&
        p.provider === "claude" &&
        !modelInfo(entries.get(p.provider) || [], model)
      )
        load();
    });
  }
  function move(id, index) {
    return edit(
      (all) => movePreset(all, id, index),
      `[data-preset-id="${CSS.escape(id)}"]`,
    );
  }
  search.oninput = () => {
    query = search.value;
    paintCatalog();
  };
  search.onkeydown = (e) => {
    if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      root.querySelector("[data-add-model]")?.click();
    }
  };
  root.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const d = b.dataset,
      index = rows().findIndex((p) => p.id === selected);
    if (d.presetId) {
      selected = d.presetId;
      paintSlots();
      root
        .querySelector(`[data-preset-id="${CSS.escape(selected)}"]`)
        ?.focus({ preventScroll: true });
      load();
    } else if (d.source) {
      provider = d.source;
      query = search.value = "";
      paintCatalog();
      load();
    } else if (d.addModel) add(d.addModel, addAt);
    else if (d.edit === "add") {
      addAt = Number(d.slot);
      search.focus();
    } else if (d.edit === "earlier" || d.edit === "later")
      move(selected, index + (d.edit === "earlier" ? -1 : 1));
    else if (d.edit === "remove") {
      const id = selected;
      edit((all) => {
        const i = all.findIndex((p) => p.id === id);
        if (i >= 0) all.splice(i, 1);
      }, "[data-edit=add]").then(() => load());
    } else if (d.edit === "refresh") load(true);
  };
  root.onchange = (e) => {
    const key = e.target.dataset.option,
      value = e.target.value,
      id = selected;
    if (key === "effort" || key === "speed")
      edit((all) => {
        const p = all.find((p) => p.id === id);
        if (p) p[key] = value;
      }, `[data-option="${key}"]`);
  };
  bindModelDrag(
    root,
    "[data-add-model],[data-preset-id]",
    ".preset-slot",
    () => root.closest(".pref-scroll"),
    (item, target) => {
      const index = Number(target.dataset.slot);
      if (item.dataset.addModel) add(item.dataset.addModel, index);
      else move(item.dataset.presetId, index);
    },
  );
  paintSlots();
  paintCatalog();
  load();
}
