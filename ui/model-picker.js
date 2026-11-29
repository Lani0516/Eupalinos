import { agentLogo, call, esc, icon, providers, toast } from "./common.js";
import { L, t } from "./locale.js";
import {
  choiceRow,
  closePicker,
  listKeys,
  searchField,
  showPicker,
} from "./picker.js";
import { defaultsFor, effortName, runOptions } from "./model-choice.js";

const normalEfforts = ["low", "medium", "high", "xhigh"];
const normalize = (s) => s.toLocaleLowerCase().replace(/[\s_.-]+/g, "");
let catalog,
  checkedAt = 0;
function models() {
  if (!catalog || Date.now() - checkedAt > 60000) {
    checkedAt = Date.now();
    catalog = call("model_catalog").catch(() => {
      catalog = null;
      return [];
    });
  }
  return catalog;
}
export function openModelPicker({
  trigger,
  settings,
  provider,
  selection = {},
  chats,
  allowProvider = false,
  above = true,
  change,
  terminal,
  resolveAnchor,
  returnToDraft,
}) {
  if (trigger.getAttribute("aria-expanded") === "true")
    return closePicker(true);
  const panel = document.createElement("section");
  panel.id = "model-picker";
  panel.className = "choice-panel model-picker";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", L("Model options", "模型選項"));
  let page = "models",
    catalogRows = [],
    loading = true;
  let current = {
    model: selection.model ?? null,
    effort: selection.effort ?? null,
    fast: !!selection.fast,
  };
  let busy = false;
  const defaults = () => defaultsFor(settings, provider);
  const effective = () => runOptions(settings, provider, current);
  const info = () =>
    provider === "codex" && catalogRows.find((m) => m.id === effective().model);
  const key = (kind, value) => `data-${kind}="${esc(value)}"`;
  const control = (action, label, end, glyph) =>
    `<button class="model-setting" data-model-action="${action}" type="button">${glyph === "agent" ? agentLogo(provider) : icon(glyph, 15)}<span>${esc(label)}</span>${end}</button>`;
  const chevron = icon("ChevronRight", 14);
  const inherited = () => L("Use default", "沿用預設");
  function results() {
    const search = panel.querySelector("input"),
      list = panel.querySelector(".choice-list");
    const query = search.value.trim();
    const q = normalize(query);
    let rows;
    if (page === "providers") {
      rows = Object.entries(providers)
        .filter(([id, name]) => normalize(id + name).includes(q))
        .map(([id, name]) =>
          choiceRow(key("agent", id), name, {
            mark: agentLogo(id),
            checked: provider === id,
          }),
        );
    } else if (page === "efforts") {
      const efforts = info()?.efforts ?? normalEfforts;
      rows = ["", ...efforts]
        .filter((v) => normalize(v + effortName(v)).includes(q))
        .map((v) =>
          choiceRow(key("effort", v), effortName(v), {
            checked: v === (current.effort ?? (defaults().effort ? null : "")),
          }),
        );
      if (
        defaults().effort &&
        (!q || normalize(inherited()).includes(q)) &&
        efforts.includes(defaults().effort)
      )
        rows.unshift(
          choiceRow("data-effort-default", inherited(), {
            detail: effortName(defaults().effort),
            checked: current.effort === null,
          }),
        );
    } else {
      const known = new Map(
        (provider === "codex" ? catalogRows : []).map((m) => [m.id, m.label]),
      );
      for (const id of [
        effective().model,
        defaults().model,
        ...chats.filter((c) => c.provider === provider).map((c) => c.model),
      ]) {
        if (id && !known.has(id)) known.set(id, id);
      }
      const available = [...known].filter(([id, label]) =>
        normalize(id + " " + label).includes(q),
      );
      available.sort(
        ([a], [b]) => Number(b === current.model) - Number(a === current.model),
      );
      rows = available.map(([id, label]) =>
        choiceRow(key("model", id), label, {
          mark: agentLogo(provider),
          detail:
            id === effective().model
              ? [effective().effort && effortName(effective().effort)]
                  .filter(Boolean)
                  .join("")
              : "",
          suffix:
            current.fast && id === effective().model ? icon("Zap", 13) : "",
          checked: id === current.model,
          title: id,
        }),
      );
      if (!q || normalize(inherited() + " " + t("CLI default")).includes(q))
        rows.unshift(
          choiceRow("data-model-default", inherited(), {
            mark: icon("Cpu"),
            detail: defaults().model || providers[provider],
            checked: current.model === null,
          }),
        );
      if (defaults().model && (!q || normalize(t("CLI default")).includes(q)))
        rows.unshift(
          choiceRow(key("model", ""), t("CLI default"), {
            mark: icon("Cpu"),
            checked: current.model === "",
          }),
        );
      if (
        query &&
        !known.has(query) &&
        !query.startsWith("-") &&
        !/[\s\u0000-\u001f\u007f]/.test(query) &&
        new TextEncoder().encode(query).length <= 256
      )
        rows.push(
          choiceRow(key("model", query), query, {
            mark: icon("Plus"),
            detail: L("Use model ID", "使用模型 ID"),
          }),
        );
      if (!query && loading && provider === "codex")
        rows.push(
          `<p role="status">${L("Loading models…", "正在載入模型⋯")}</p>`,
        );
    }
    list.innerHTML =
      rows.join("") || `<p role="status">${t("No matches.")}</p>`;
  }
  function draw(focus = true) {
    const root = page === "models",
      details = info();
    const label =
      page === "providers"
        ? L("Search agents", "搜尋代理")
        : page === "efforts"
          ? L("Search effort levels", "搜尋推理強度")
          : L("Search models or enter an ID", "搜尋模型或輸入 ID");
    const heading = root
      ? ""
      : `<button class="model-back" type="button" data-model-action="back">${icon("ArrowLeft", 14)}${page === "providers" ? t("Agent") : L("Reasoning effort", "推理強度")}</button>`;
    let controls = "";
    if (root) {
      if (allowProvider)
        controls += control(
          "providers",
          t("Agent"),
          `<small>${esc(providers[provider])}</small>${chevron}`,
          "agent",
        );
      if (provider === "codex" && (!details || details.efforts.length))
        controls += control(
          "efforts",
          L("Effort", "推理強度"),
          `<small>${effortName(effective().effort)}</small>${chevron}`,
          "SlidersHorizontal",
        );
      if (details?.fast)
        controls += `<button class="model-setting" type="button" data-model-action="fast" role="switch" aria-checked="${current.fast}" title="${L("Request priority service for this chat. May increase usage.", "為此聊天要求優先服務，可能會提高用量。")}">${icon("Zap", 15)}<span>${L("Prefer Fast", "優先使用 Fast")}</span><kbd>⇧⌘F</kbd><i class="picker-switch"></i></button>`;
    }
    const cycle =
      provider === "codex" && (!details || details.efforts.length)
        ? `<button type="button" data-model-action="cycle"><kbd>⇧⌘/</kbd>${L("Cycle effort", "切換強度")}</button>`
        : "";
    panel.innerHTML = `${heading}${searchField(label)}<div class="choice-list" aria-label="${label}"></div>${controls ? `<div class="choice-actions">${controls}</div>` : ""}${root ? `<div class="model-foot"><span>${allowProvider ? t("New chat") : L("This chat", "目前聊天")}</span>${cycle}${terminal ? `<button type="button" data-model-action="terminal">${icon("SquareTerminal", 14)}${t("Interactive agent CLI")}</button>` : ""}</div>` : ""}`;
    const input = panel.querySelector("input");
    input.oninput = results;
    results();
    if (focus) input.focus({ preventScroll: true });
  }
  async function apply(nextProvider, next, returnPage) {
    if (busy) return;
    busy = true;
    try {
      await change(nextProvider, next);
      provider = nextProvider;
      current = next;
      if (!panel.isConnected) return;
      if (returnPage) {
        page = "models";
        draw();
      } else {
        closePicker(true);
        returnToDraft?.();
      }
    } catch (e) {
      toast(e);
    } finally {
      busy = false;
    }
  }
  panel.onclick = (e) => {
    const b = e.target.closest("button");
    if (!b || busy) return;
    const data = b.dataset;
    if (data.modelAction === "terminal") {
      closePicker();
      terminal();
      return;
    }
    if (data.modelAction === "cycle") {
      const choices = ["", ...(info()?.efforts ?? normalEfforts)];
      const effort =
        choices[(choices.indexOf(effective().effort) + 1) % choices.length];
      return apply(provider, { ...current, effort }, true);
    }
    if (data.modelAction === "fast")
      return apply(provider, { ...current, fast: !current.fast }, true);
    if (data.modelAction) {
      page = data.modelAction === "back" ? "models" : data.modelAction;
      draw();
      return;
    }
    if ("agent" in data)
      return apply(
        data.agent,
        data.agent === provider
          ? current
          : { model: null, effort: null, fast: false },
        true,
      );
    if ("effort" in data || "effortDefault" in data)
      return apply(
        provider,
        { ...current, effort: data.effort ?? null },
        false,
      );
    if ("model" in data || "modelDefault" in data) {
      const model = data.model ?? null;
      const entry =
        provider === "codex" &&
        catalogRows.find((m) => m.id === (model ?? defaults().model));
      const effort =
        entry &&
        !entry.efforts.includes(effective().effort) &&
        effective().effort
          ? ""
          : current.effort;
      return apply(
        provider,
        { model, effort, fast: !!entry?.fast && current.fast },
        false,
      );
    }
  };
  panel.onkeydown = (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (
      page === "models" &&
      e.metaKey &&
      e.shiftKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      const action =
        e.code === "Slash" || e.key === "?"
          ? "cycle"
          : e.key.toLowerCase() === "f"
            ? "fast"
            : "";
      const button =
        action && panel.querySelector(`[data-model-action="${action}"]`);
      if (button) {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) button.click();
        return;
      }
    }
    if (page !== "models" && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      page = "models";
      draw();
      return;
    }
    const rowSelector =
      e.key === "Enter"
        ? ".choice-list button"
        : ".choice-list button,.choice-actions button,.model-foot button";
    listKeys(e, panel.querySelector("input"), [
      ...panel.querySelectorAll(rowSelector),
    ]);
  };
  draw(false);
  showPicker(trigger, panel, { above, resolveAnchor, remove: true });
  models().then((items) => {
    catalogRows = items;
    loading = false;
    if (!panel.isConnected || page !== "models") return;
    const input = panel.querySelector("input");
    const query = input.value;
    const focused = document.activeElement;
    if (focused === input && !query) draw();
    else if (!query && !panel.contains(focused)) draw(false);
    else results();
  });
}
