import { agentLogo, esc, icon, providers, toast } from "./common.js";
import { L, t } from "./locale.js";
import { bindModelDrag, grip, movePreset } from "./model-order.js";
import { catalog, modelInfo, validModelId } from "./model-catalog.js";
import {
  effortName,
  optionSummary,
  optionsFor,
  presets,
  updatePresets,
  speedName,
  titleFor,
} from "./model-choice.js";

const normalize = (s) => s.toLocaleLowerCase().replace(/[\s_.-]+/g, "");
const row = (key, value, label, { mark = "", detail = "", checked } = {}) =>
  `<button type="button" class="model-row" data-${key}="${esc(value)}" ${checked === undefined ? "" : `aria-pressed="${checked}"`}>${mark}<span>${esc(label)}</span>${detail ? `<small>${esc(detail)}</small>` : ""}${checked ? icon("Check", 15) : ""}</button>`;

export function openModelPicker({
  anchor,
  state,
  choice,
  allowProvider = false,
  change,
  manage,
  terminal,
  returnFocus,
  rootId,
}) {
  const trigger = anchor();
  if (!trigger || document.querySelector("#model-picker[open]")) return;
  // A second modal owns its hit-test area even where it extends outside the draft dialog.
  // In particular, WebKit can move focus to the parent between mouse-down and click.
  const panel = document.createElement("dialog");
  panel.id = "model-picker";
  panel.setAttribute("aria-label", L("Model options", "模型選項"));
  const parent = trigger.closest("dialog");
  const abort = new AbortController();
  let current = { ...choice },
    items = [],
    error = "",
    loading = false,
    page = "models",
    request = 0,
    busy = false;
  const allPresets = () =>
    presets(state.settings).filter(
      (p) => allowProvider || p.provider === current.provider,
    );
  const info = () => modelInfo(items, current.model);
  const labelOf = (id) => titleFor(id, current.provider);
  const matches = (text, q) => normalize(text).includes(normalize(q));
  const selected = (p) =>
    ["provider", "model", "effort", "speed"].every((k) => p[k] === current[k]);
  let lastAnchor = trigger;
  function position() {
    const a = anchor();
    if (!a?.isConnected || a.closest("[inert]") || (parent && !parent.open)) {
      close(false);
      return;
    }
    if (lastAnchor !== a) lastAnchor.setAttribute("aria-expanded", "false");
    lastAnchor = a;
    a.setAttribute("aria-expanded", "true");
    a.setAttribute("aria-controls", panel.id);
    const r = a.getBoundingClientRect(),
      gap = 5,
      margin = 8;
    const above = r.top - gap - margin,
      below = innerHeight - r.bottom - gap - margin;
    const up = above >= 300 || above > below;
    panel.style.maxHeight = Math.max(0, up ? above : below) + "px";
    panel.style.left =
      Math.max(
        margin,
        Math.min(r.left, innerWidth - panel.offsetWidth - margin),
      ) + "px";
    panel.style.top = up ? "auto" : r.bottom + gap + "px";
    panel.style.bottom = up ? innerHeight - r.top + gap + "px" : "auto";
  }
  function close(restore = true) {
    if (!panel.open) return;
    abort.abort();
    observer.disconnect();
    lastAnchor.setAttribute("aria-expanded", "false");
    lastAnchor.removeAttribute("aria-controls");
    panel.close();
    panel.remove();
    if (restore) (returnFocus?.() || anchor())?.focus({ preventScroll: true });
  }
  let pressed = false,
    refreshPending = false;
  const observer = new MutationObserver(() => {
    if (!lastAnchor.isConnected || (parent && !parent.open)) position();
  });
  const toolbar = () => {
    const controls = [];
    if (allowProvider)
      controls.push(
        row("page", "providers", t("Agent"), {
          mark: agentLogo(current.provider),
          detail: providers[current.provider],
        }),
      );
    if (info()?.efforts.length || current.effort)
      controls.push(
        row("page", "efforts", L("Effort", "推理強度"), {
          mark: icon("SlidersHorizontal"),
          detail: effortName(current.effort),
        }),
      );
    if (info()?.speeds.length || current.speed)
      controls.push(
        row("page", "speeds", L("Speed", "速度"), {
          mark: icon("Zap"),
          detail: speedName(current.speed),
        }),
      );
    return controls.join("");
  };
  function results() {
    const query = panel.querySelector("input").value.trim();
    const rows = [];
    if (page === "efforts" || page === "speeds") {
      const effort = page === "efforts";
      const key = effort ? "effort" : "speed",
        label = effort ? effortName : speedName;
      for (const value of ["", ...(info()?.[page] || [])])
        if (matches(value + label(value), query))
          rows.push(
            row(key, value, label(value), { checked: current[key] === value }),
          );
    } else if (page === "providers") {
      for (const [id, name] of Object.entries(providers))
        if (matches(name + id, query))
          rows.push(
            row("provider", id, name, {
              mark: agentLogo(id),
              checked: current.provider === id,
            }),
          );
    } else {
      const saved = allPresets();
      for (const p of saved) {
        const label = titleFor(p.model, p.provider);
        if (
          matches(
            [p.model, label, optionSummary(p), p.provider].join(" "),
            query,
          )
        )
          rows.push(
            row("preset", p.id, label, {
              mark: grip() + agentLogo(p.provider),
              detail: optionSummary(p),
              checked: saved.find(selected)?.id === p.id,
            }),
          );
      }
      if (!saved.length || query || page === "catalog") {
        const known = new Map(items.map((m) => [m.id, m.label]));
        for (const id of [
          current.model,
          state.settings["model_" + current.provider],
          ...state.chats
            .filter((c) => c.provider === current.provider)
            .map((c) => c.model),
        ])
          if (id && !known.has(id)) known.set(id, labelOf(id));
        for (const [id, label] of known) {
          if (matches(id + " " + label, query))
            rows.push(
              row("model", id, label, {
                mark: agentLogo(current.provider),
                checked: id === current.model && !saved.some(selected),
              }),
            );
        }
        if (validModelId(query) && !known.has(query))
          rows.push(
            row("model", query, query, {
              mark: icon("Plus"),
              detail: L("Use model ID", "使用模型 ID"),
            }),
          );
        if (!query)
          rows.push(
            row("model", "", t("CLI default"), {
              mark: icon("Cpu"),
              checked: !current.model,
            }),
          );
      }
      if (saved.length && page === "models" && !query)
        rows.push(
          row("page", "catalog", L("Browse models", "瀏覽模型"), {
            mark: icon("Search"),
          }),
        );
      if (loading && (!saved.length || page === "catalog" || query))
        rows.push(
          `<p role="status">${L("Loading models…", "正在載入模型⋯")}</p>`,
        );
      if (error && (!saved.length || page === "catalog" || query))
        rows.push(
          `<p role="status" title="${esc(error)}">${L("Catalog unavailable. Enter a model ID or retry.", "無法載入模型清單。可輸入模型 ID 或重試。")}</p>` +
            row("retry", "", t("Refresh"), { mark: icon("RefreshCw") }),
        );
    }
    panel.querySelector(".model-results").innerHTML =
      rows.join("") || `<p role="status">${t("No matches.")}</p>`;
    panel.querySelector(".model-controls").innerHTML = [
      "models",
      "catalog",
    ].includes(page)
      ? toolbar()
      : "";
  }
  function draw() {
    const root = page === "models";
    const searchLabel = {
      models: L("Search models or enter an ID", "搜尋模型或輸入 ID"),
      catalog: L("Search models or enter an ID", "搜尋模型或輸入 ID"),
      providers: L("Search agents", "搜尋代理"),
      efforts: L("Choose effort", "選擇推理強度"),
      speeds: L("Choose speed", "選擇速度"),
    }[page];
    panel.innerHTML = `${!root ? row("page", "models", t("Back"), { mark: icon("ArrowLeft", 14) }) : ""}<label class="model-search">${icon("Search", 16)}<input autofocus type="search" aria-label="${searchLabel}" placeholder="${searchLabel}" spellcheck="false" autocomplete="off"></label><div class="model-results"></div><div class="model-controls"></div>${root ? `<div class="model-foot"><button type="button" data-manage>${icon("Settings2", 14)}${L("Edit presets", "編輯預設模型")}</button>${terminal ? `<button type="button" data-terminal>${icon("SquareTerminal", 14)}${t("Interactive agent CLI")}</button>` : ""}</div>` : ""}`;
    const input = panel.querySelector("input");
    input.oninput = results;
    results();
    if (panel.open) {
      position();
      input.focus({ preventScroll: true });
    }
  }
  async function fetchModels(refresh = false) {
    const generation = ++request;
    loading = true;
    error = "";
    items = [];
    results();
    try {
      const models = await catalog(current.provider, state.settings, {
        refresh,
        root: rootId,
        model: current.model,
      });
      if (generation === request) items = models;
    } catch (err) {
      if (generation === request) error = String(err);
    }
    if (generation === request && panel.open) {
      loading = false;
      if (pressed) refreshPending = true;
      else {
        results();
        position();
      }
    }
  }
  async function apply(next, keepOpen = false) {
    if (busy) return;
    busy = true;
    try {
      await change(next);
      const changedProvider = current.provider !== next.provider;
      current = next;
      if (!panel.open) return;
      if (!keepOpen) return close();
      page = "models";
      if (changedProvider) items = [];
      draw();
      if (changedProvider) await fetchModels();
    } catch (e) {
      const problem =
        panel.querySelector("[role=alert]") ||
        panel.appendChild(document.createElement("p"));
      problem.setAttribute("role", "alert");
      problem.textContent = String(e);
    } finally {
      busy = false;
    }
  }
  let backdropDown = false;
  function outside(e) {
    const r = panel.getBoundingClientRect();
    return (
      e.target === panel &&
      (e.clientX < r.left ||
        e.clientX >= r.right ||
        e.clientY < r.top ||
        e.clientY >= r.bottom)
    );
  }
  panel.onpointerdown = (e) => {
    backdropDown = outside(e);
    pressed = !backdropDown;
  };
  const endPress = () => {
    pressed = false;
    if (refreshPending) {
      refreshPending = false;
      setTimeout(() => {
        if (panel.open) {
          results();
          position();
        }
      }, 0);
    }
  };
  panel.addEventListener("click", endPress);
  panel.addEventListener("pointercancel", endPress);
  panel.addEventListener("pointerup", () => {
    setTimeout(() => {
      if (pressed) endPress();
    }, 0);
  });
  bindModelDrag(
    panel,
    "[data-preset]",
    "[data-preset]",
    () => panel.querySelector(".model-results"),
    (item, target) => {
      updatePresets(state, (all) =>
        movePreset(
          all,
          item.dataset.preset,
          all.findIndex((p) => p.id === target.dataset.preset),
        ),
      )
        .then(() => {
          if (panel.open) results();
        })
        .catch(toast);
    },
  );
  panel.onclick = (e) => {
    if (backdropDown && outside(e)) return close(false);
    const b = e.target.closest("button");
    if (!b || busy) return;
    const d = b.dataset;
    if ("page" in d) {
      page = d.page;
      return draw();
    }
    if ("retry" in d) return fetchModels(true);
    if ("manage" in d || "terminal" in d) {
      close(false);
      Promise.resolve("manage" in d ? manage() : terminal()).catch(toast);
      return;
    }
    if ("provider" in d)
      return apply(
        { provider: d.provider, ...optionsFor(state.settings, d.provider) },
        true,
      );
    if ("preset" in d) {
      const p = allPresets().find((p) => p.id === d.preset);
      if (p)
        return apply({
          provider: p.provider,
          ...optionsFor(state.settings, p.provider, p),
        });
    }
    if ("model" in d) {
      const m = modelInfo(items, d.model);
      return apply({
        ...current,
        model: d.model,
        effort: m?.efforts.includes(current.effort) ? current.effort : "",
        speed: m?.speeds.includes(current.speed) ? current.speed : "",
      });
    }
    if ("effort" in d) return apply({ ...current, effort: d.effort }, true);
    if ("speed" in d) return apply({ ...current, speed: d.speed }, true);
  };
  panel.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  panel.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      e.preventDefault();
      return close();
    }
    if (e.metaKey && e.shiftKey && !e.altKey && !e.ctrlKey) {
      const key =
        e.code === "Slash" || e.key === "?"
          ? "effort"
          : e.key.toLowerCase() === "f"
            ? "speed"
            : "";
      const values =
        key === "effort"
          ? info()?.efforts
          : key === "speed"
            ? info()?.speeds
            : null;
      if (!values?.length) return;
      e.preventDefault();
      return apply(
        {
          ...current,
          [key]: values[(values.indexOf(current[key]) + 1) % values.length],
        },
        true,
      );
    }
    const input = panel.querySelector("input");
    const rows = [
      ...panel.querySelectorAll(
        ".model-results button,.model-controls button,.model-foot button",
      ),
    ];
    if (e.key === "Enter" && e.target === input) {
      e.preventDefault();
      if (!e.repeat) rows[0]?.click();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const order = [input, ...rows],
        idx = order.indexOf(e.target);
      order[
        (idx + (e.key === "ArrowDown" ? 1 : -1) + order.length) % order.length
      ].focus();
    }
  };
  draw();
  document.body.append(panel);
  panel.showModal();
  position();
  observer.observe(document.body, { childList: true, subtree: true });
  parent?.addEventListener(
    "close",
    () => {
      if (!parent.open) close(false);
    },
    { signal: abort.signal },
  );
  window.addEventListener("resize", position, { signal: abort.signal });
  fetchModels();
}
