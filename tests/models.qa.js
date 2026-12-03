// Executed only by the isolated desktop QA build, using the local fixture CLIs.
window.qaModels = async ({
  call,
  delay,
  until,
  el,
  click,
  action,
  text,
  assert,
  dir,
  again,
}) => {
  const sol = "gpt-6.2-sol",
    astra = "gpt-6.2-astra",
    opus = "claude-opus-5-5";
  const saved = async () =>
    JSON.parse(
      (await call("state")).settings.find((s) => s.key === "model_presets")
        ?.value || "[]",
    );
  let pointerTrace = [];
  const waitSaved = async (fn) => {
    try {
      await until(async () => fn(await saved()), "Preset change persisted");
    } catch (e) {
      throw Error(
        e +
          " · " +
          JSON.stringify(await saved()) +
          " · " +
          pointerTrace.join(" / "),
      );
    }
  };
  const get = (s) => until(() => el(s), "Missing " + s);
  async function point(s) {
    const b = await until(async () => {
      const current = el(s);
      if (!current || !current.getClientRects().length) return;
      current.scrollIntoView({ block: "nearest" });
      await delay(40);
      if (current.isConnected && current.getBoundingClientRect().width > 0)
        return current;
    }, "Visible pointer target " + s);
    const r = b.getBoundingClientRect(),
      x = r.left + r.width / 2,
      y = r.top + r.height / 2;
    if (!b.contains(document.elementFromPoint(x, y)))
      throw Error(
        "Cannot hit-test " +
          s +
          " at " +
          x +
          "," +
          y +
          "; hit " +
          document.elementFromPoint(x, y)?.outerHTML.slice(0, 200),
      );
    return { x, y };
  }
  const mouse = async (phase, pos) => {
    await until(async () => {
      const status = await call("qa_mouse_event", { phase, ...pos });
      if (status < 0) throw Error("Native pointer outside QA window");
      return status === 1;
    }, "Waiting for the native test gesture");
    await delay(55);
  };
  async function press(s) {
    const p = await point(s);
    await mouse("down", p);
    await mouse("up", p);
  }
  async function drag(from, to) {
    const a = await point(from + " .model-grip"),
      b = await point(to);
    pointerTrace = [
      `from ${from} ${Math.round(a.x)},${Math.round(a.y)} to ${to} ${Math.round(b.x)},${Math.round(b.y)}`,
    ];
    const track = (e) =>
      pointerTrace.push(
        [
          e.type,
          e.target.closest("button")?.outerHTML.split(">")[0].slice(0, 100),
          Math.round(e.clientX),
          Math.round(e.clientY),
          e.buttons,
          document
            .elementFromPoint(e.clientX, e.clientY)
            ?.closest("[data-slot],[data-preset]")?.dataset.slot,
        ].join(" "),
      );
    const events = [
      "pointerdown",
      "pointermove",
      "pointerup",
      "pointercancel",
      "dragstart",
    ];
    events.forEach((type) => document.addEventListener(type, track, true));
    await mouse("down", a);
    for (let i = 1; i <= 7; i++)
      await mouse("drag", {
        x: a.x + ((b.x - a.x) * i) / 7,
        y: a.y + ((b.y - a.y) * i) / 7,
      });
    await mouse("up", b);
    events.forEach((type) => document.removeEventListener(type, track, true));
  }
  const list = "#choice-list";
  const keyOn = (node, key) =>
    node.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  async function changeChoice(selector, value) {
    await press(selector);
    await press(
      `${list} [role="option"][value="${CSS.escape(value)}"]:not(:disabled)`,
    );
    await until(() => !el(list), "Choice was applied");
  }
  async function offered(selector) {
    await press(selector);
    const menu = await get(list);
    const allowed = [
      ...menu.querySelectorAll('[role="option"]:not(:disabled)'),
    ].map((b) => b.value);
    keyOn(document.activeElement, "Escape");
    return allowed;
  }
  async function captureChoice(theme) {
    await press('[data-option="effort"]');
    const panel = await get("#choice-menu[open]");
    const field = el('[data-option="effort"]'),
      rect = panel.getBoundingClientRect();
    const probe = document.createElement("span");
    probe.style.color = "var(--bubble)";
    panel.append(probe);
    const followsTheme =
      getComputedStyle(panel).backgroundColor === getComputedStyle(probe).color;
    probe.remove();
    assert(
      document.documentElement.dataset.theme === theme &&
        followsTheme &&
        rect.left >= 0 &&
        rect.right <= innerWidth &&
        rect.top >= 0 &&
        rect.bottom <= innerHeight &&
        el('#choice-list [aria-selected="true"]').value === field.value,
      "The " +
        theme +
        " list uses the active palette, fits the viewport and marks the current value",
    );
    await Promise.all(
      field
        .getAnimations({ subtree: true })
        .map((a) => a.finished.catch(() => {})),
    );
    await call("qa_capture", { name: "choice-" + theme });
    keyOn(document.activeElement, "Escape");
    assert(
      !panel.open && document.activeElement === field,
      "Escape returns to the " + theme + " choice field",
    );
  }
  const escape = () =>
    el("#model-picker input").dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  const preset = async (id) =>
    `#model-picker [data-preset="${(await saved()).find((p) => p.model === id).id}"]`;
  if (again) {
    const all = await saved();
    assert(
      all.map((p) => p.model).join() === [sol, astra, opus].join() &&
        all[0].speed === "ultrafast" &&
        all[0].effort === "ultra",
      "Preset order, effort and speed survive relaunch",
    );
    const chat = (await call("state")).chats.find((c) => c.model === astra);
    assert(
      chat?.speed === "fast" &&
        chat.effort === "max" &&
        el("#composer .model-control").textContent.includes("Astra"),
      "Chat model and its overrides survive relaunch",
    );
    return;
  }
  if (!el("#experience").hidden) {
    const language = await get('[data-pref="language"]');
    keyOn(language, "ArrowDown");
    await get(list);
    keyOn(document.activeElement, "End");
    keyOn(document.activeElement, "Enter");
    await until(
      () =>
        document.documentElement.lang === "zh-Hant" &&
        el('[data-pref="language"]').value === "zh-Hant",
      "Guide language selection applied",
    );
    assert(
      !el("select") && !el(list),
      "Onboarding language uses the themed list and supports keyboard selection",
    );
    await click('[data-x="finish"]');
  }
  const fixture = await call("repo_add", { path: dir + "/fixture" });
  const otherRepo = await call("repo_add", { path: dir + "/demo-library" });
  await call("setting", { key: "codex", value: dir + "/fixture-agent" });
  await action("preferences");
  await click('[data-page="appearance"]');
  await click('[data-choice="theme"][data-value="slate"]');
  await click('[data-page="models"]');
  await get(`[data-add-model="${astra}"]`);
  assert(
    !el('[data-add-model="gpt-fixture-next"]'),
    "Initial paginated Codex catalog contains only current entries",
  );
  await click('[data-x="back"]');
  await click('#nav [data-action="create"]');
  await until(
    () =>
      el("#dialog .model-control")?.textContent.includes("GPT-6.2 Sol") &&
      el("#dialog .model-control").textContent.includes("中等"),
    "Resolve empty loadout to an explicit Codex model and effort",
  );
  await press("#dialog .model-control");
  await get(`#model-picker [data-model="${sol}"]`);
  assert(
    !el('#model-picker [data-model=""]'),
    "A fresh workspace offers concrete models without a default placeholder",
  );
  await press('#model-picker [data-page="efforts"]');
  assert(
    [...el("#model-picker").querySelectorAll("[data-effort]")]
      .map((row) => row.dataset.effort)
      .join() === "low,medium,high,xhigh,max,ultra",
    "Codex effort choices come directly from that model",
  );
  escape();
  await press("#dialog .model-control");
  await press('#model-picker [data-page="providers"]');
  await press('#model-picker [data-provider="claude"]');
  await until(
    () =>
      el("#dialog .model-control")?.textContent.includes("Opus 5.5") &&
      el("#dialog .model-control").textContent.includes("中等"),
    "Claude reports its resolved default alias and a concrete supported effort",
  );
  escape();
  await click('#dialog [data-action="dismiss"]');
  await call("setting", { key: "model_claude", value: "retired-claude-model" });
  await action("preferences");
  await click('[data-x="back"]');
  await click('#nav [data-action="create"]');
  await press("#dialog .model-control");
  await press('#model-picker [data-page="providers"]');
  await press('#model-picker [data-provider="claude"]');
  await press(`#model-picker [data-model="${opus}"]`);
  await until(() => !el("#model-picker"), "Accept replacement Claude model");
  assert(
    el('#dialog [name="provider"]').value === "claude" &&
      el("#dialog .model-control").textContent.includes("Opus 5.5"),
    "A retired provider override can be replaced directly from the live catalog",
  );
  await click('#dialog [data-action="dismiss"]');
  await call("setting", { key: "model_claude", value: "" });
  await action("preferences");
  await click('[data-page="models"]');
  await get(`[data-add-model="${astra}"]`);
  await call("qa_model_catalog_version", { expanded: true });
  await press('[data-edit="refresh"]');
  const futureCodex = await get('[data-add-model="gpt-fixture-next"]');
  assert(
    futureCodex.textContent.includes("novel-test"),
    "Refresh discovers a new Codex model and a previously unknown effort on page two",
  );
  await press('[data-add-model="gpt-fixture-next"]');
  await waitSaved(
    (a) => a[0]?.effort === "novel-test" && a[0].speed === "standard",
  );
  assert(
    el('[data-option="effort"]').textContent.includes("novel-test") &&
      (await offered('[data-option="effort"]')).join() === "low,novel-test",
    "A new provider effort is rendered verbatim and saved without an application update",
  );
  await press('[data-edit="remove"]');
  await waitSaved((a) => !a.length);
  await press('[data-source="claude"]');
  await press('[data-edit="refresh"]');
  await press('[data-add-model="claude-fixture-next"]');
  await waitSaved(
    (a) => a[0]?.model === "claude-fixture-next" && a[0].effort === "low",
  );
  await changeChoice('[data-option="effort"]', "adaptive-test");
  await waitSaved((a) => a[0]?.effort === "adaptive-test");
  assert(
    true,
    "Claude catalog changes and new effort names reach settings without a restart",
  );
  await press('[data-edit="remove"]');
  await waitSaved((a) => !a.length);
  await press('[data-source="codex"]');
  await press(`[data-add-model="${astra}"]`);
  await waitSaved(
    (a) =>
      a.length === 1 &&
      a[0].model === astra &&
      a[0].effort === "high" &&
      a[0].speed === "standard",
  );
  assert(
    !el('[data-add-model="hidden-model"]'),
    "Hidden catalog entries stay out of the settings library",
  );
  await changeChoice('[data-option="effort"]', "max");
  await waitSaved((a) => a[0].effort === "max");
  await changeChoice('[data-option="speed"]', "fast");
  await waitSaved((a) => a[0].speed === "fast");
  assert(
    !(await offered('[data-option="speed"]')).includes("ultrafast"),
    "Astra offers only the speeds advertised for this account",
  );
  await drag(`[data-add-model="${sol}"]`, '.preset-slot[data-slot="0"]');
  await waitSaved((a) => a[0]?.model === sol && a.length === 2);
  await changeChoice('[data-option="effort"]', "ultra");
  await waitSaved((a) => a[0].effort === "ultra");
  await changeChoice('[data-option="speed"]', "ultrafast");
  await waitSaved((a) => a[0].speed === "ultrafast");
  assert(
    true,
    "A native drag adds Sol at the first slot with independent Ultra effort and Ultrafast speed",
  );
  await drag('[data-slot="0"]', '[data-slot="1"]');
  await waitSaved((a) => a[1]?.model === sol);
  await drag('[data-slot="1"]', '[data-slot="0"]');
  await waitSaved((a) => a[0]?.model === sol);
  assert(true, "Both drag directions reorder saved presets");
  await press('[data-source="claude"]');
  await press(`[data-add-model="${opus}"]`);
  await waitSaved((a) => a.length === 3);
  await changeChoice('[data-option="effort"]', "max");
  await waitSaved((a) => a[2].effort === "max");
  await changeChoice('[data-option="speed"]', "fast");
  await waitSaved((a) => a[2].speed === "fast");
  await press('[data-add-model="claude-sonnet-5-5"]');
  await waitSaved((a) => a.length === 4);
  assert(
    el('[data-option="speed"]').disabled &&
      el('[data-option="speed"]').value === "standard" &&
      !(await offered('[data-option="effort"]')).includes("max"),
    "Claude choices follow per-model capabilities",
  );
  await press('[data-edit="remove"]');
  await waitSaved((a) => a.length === 3);
  await press('[data-source="codex"]');
  await press('[data-slot="0"]');
  await call("qa_capture", { name: "model-presets" });
  await captureChoice("slate");
  for (const theme of ["dark", "light"]) {
    await click('[data-page="appearance"]');
    await click(`[data-choice="theme"][data-value="${theme}"]`);
    await click('[data-page="models"]');
    await until(
      () => el('[data-option="effort"]:not(:disabled)'),
      "Load model options for theme",
    );
    await captureChoice(theme);
  }
  await click('[data-page="appearance"]');
  await click('[data-choice="theme"][data-value="slate"]');
  await click('[data-x="back"]');
  await click('.workspace-heading [data-action="workspace-list-menu"]');
  await click('#action-menu [data-action="add-project"]');
  await changeChoice("#picker-location", "remote");
  await until(
    () => el("#picker-search") && el("#picker-location").value === "remote",
    "Choose SSH location",
  );
  await changeChoice("#picker-location", "local");
  assert(
    el("#project-picker").open && el("#picker-location").value === "local",
    "The project location list works inside its dialog",
  );
  await click('#project-picker [data-pick="cancel"]');
  await click('#nav [data-action="create"]');
  await until(
    () => el("#dialog[open] .model-control")?.textContent.includes("Ultrafast"),
    "First preset is the workspace default",
  );
  const draft = el('[name="draft"]');
  text(draft, "Draft survives model clicks");
  await press(".workspace-bar .project-trigger");
  await press(`#repo-picker [data-repository="${fixture.id}"]`);
  await until(() => !el(".base-trigger").disabled, "Load chosen repository");
  assert(
    new FormData(draft.closest("form")).get("repo") === fixture.id &&
      draft.value === "Draft survives model clicks",
    "Workspace repo choice submits the selected ID and preserves the draft",
  );
  draft.focus();
  draft.setSelectionRange(6);
  await press("#dialog .model-control");
  await press('#model-picker [data-page="catalog"]');
  await press(`#model-picker [data-model="${astra}"]`);
  await until(() => !el("#model-picker"), "Accept model row with the mouse");
  assert(
    el("#dialog").open &&
      el("#dialog .model-control").textContent.includes("Astra") &&
      draft.value === "Draft survives model clicks" &&
      document.activeElement === draft &&
      draft.selectionStart === 6,
    "Clicking a model above the workspace dialog preserves the draft, focus and caret",
  );
  await press("#dialog .model-control");
  await press('#model-picker [data-page="efforts"]');
  assert(
    !!el('#model-picker [data-effort="max"]'),
    "Native click opens effort submenu",
  );
  escape();
  await press("#dialog .model-control");
  await press("#model-picker [data-manage]");
  await get(".preset-slots");
  await click('[data-x="back"]');
  assert(
    el("#dialog").open && draft.value === "Draft survives model clicks",
    "Return from preset settings restores the open workspace draft",
  );
  await press("#dialog .model-control");
  await press(await preset(sol));
  text(draft, "");
  await click(".base-trigger");
  await click(".ref-overrides summary");
  text(el('[name="name"]'), "Model presets");
  text(el('[name="branch"]'), "test/model-presets");
  await click("#dialog [type=submit]");
  await until(
    () => el("#prompt") && document.activeElement === el("#prompt"),
    "Workspace creation finishes and focuses the composer",
  );
  const chat = (await call("state")).chats[0].id;
  const checkArgs = async (prompt, start, tier, level, id) => {
    text(el("#prompt"), prompt);
    await click('#composer [data-action="send"]:not(:disabled)');
    const args = await until(async () => {
      const history = await call("history", { chat });
      const index = history.findIndex((r) => r.body === prompt);
      if (index < 0) return;
      const reply = history
        .slice(index + 1)
        .find((r) => r.role === "assistant");
      if (reply) return JSON.parse(reply.body);
    }, "Receive fixture reply for " + prompt);
    assert(
      args.includes('model_reasoning_effort="' + level + '"') &&
        args.includes('service_tier="' + tier + '"') &&
        args[args.indexOf("--model") + 1] === id &&
        args.includes("resume") === !start,
      "Exact model, effort and speed reached " +
        (start ? "new" : "resumed") +
        " CLI",
    );
    await until(async () => !(await call("active")).length, "Agent exits");
  };
  await checkArgs("Check model options", true, "ultrafast", "ultra", sol);
  await press("#composer .model-control");
  await get(await preset(sol));
  await drag(await preset(sol), await preset(astra));
  await waitSaved((a) => a[0].model === astra);
  await drag(await preset(sol), await preset(astra));
  await waitSaved((a) => a[0].model === sol);
  assert(
    !!el("#model-picker[open]"),
    "Dragging within the quick picker persists order and keeps it open",
  );
  await call("qa_capture", { name: "model-picker" });
  await press(await preset(astra));
  await checkArgs("Check resumed model options", false, "fast", "max", astra);
  await press("#composer .model-control");
  await press('#model-picker [data-page="catalog"]');
  await call("qa_model_catalog_version", { expanded: false });
  await press("#model-picker [data-retry]");
  await until(
    () =>
      !el('#model-picker [data-model="gpt-fixture-next"]') &&
      el('#model-picker [data-model="gpt-6.2-sol"]'),
    "Quick picker removes retired models after refresh",
  );
  await call("qa_model_catalog_version", { expanded: true });
  await press("#model-picker [data-retry]");
  await press('#model-picker [data-model="gpt-fixture-next"]');
  await press("#composer .model-control");
  await press('#model-picker [data-page="speeds"]');
  await press('#model-picker [data-speed="burst-test"]');
  await until(
    () => el(".compose-foot .model-speed")?.textContent.includes("burst-test"),
    "A newly advertised service tier can be selected",
  );
  escape();
  await checkArgs(
    "Check a newly advertised effort",
    false,
    "burst-test",
    "novel-test",
    "gpt-fixture-next",
  );
  await press("#composer .model-control");
  await press(await preset(astra));
  await action("newchat");
  assert(
    el("#dialog .model-control").textContent.includes("Sol"),
    "A new chat uses the first preset after a per-chat switch",
  );
  await press("#dialog .model-control");
  await press(await preset(opus));
  await until(
    () =>
      !el("#model-picker[open]") &&
      el('#dialog [name="provider"]')?.value === "claude",
    "Apply the Claude preset before submitting the new chat",
  );
  await press("#dialog [type=submit]");
  await until(
    () =>
      el("#chat-status")?.dataset.provider === "claude" &&
      el("#composer").dataset.chat !== chat,
    "Open the newly created Claude chat",
  );
  const chats = (await call("state")).chats;
  assert(
    chats.some(
      (c) =>
        c.id !== chat &&
        c.provider === "claude" &&
        c.model === opus &&
        c.speed === "fast",
    ),
    "A Claude preset creates a separate chat with its options",
  );
  await click(`[data-action="switch-chat"][data-id="${chat}"]`);
  const state = await call("state"),
    root = state.roots.find(
      (r) => r.id === chats.find((c) => c.id === chat).root,
    );
  const path = "src/navigation.ts",
    original = (await call("file", { root: root.id, path })).text;
  await call("save_file", {
    root: root.id,
    path,
    original,
    text: original + "// choice fixture\n",
  });
  await click('[data-action="panel"][data-id="changes"]');
  await action("refresh");
  await click(`[data-action="diff"][data-path="${path}"]`);
  await changeChoice("#diff-scope", "working");
  await until(
    () =>
      el("#diff-scope")?.value === "working" &&
      el("#view").textContent.includes("choice fixture"),
    "Diff scope selection rerenders the file",
  );
  assert(true, "The review toolbar switches the diff scope");
  await click(`[data-action="switch-chat"][data-id="${chat}"]`);
  const extra = await call("root_add", {
    repo: otherRepo.id,
    space: root.space,
    branch: "test/second-model-root",
    base: "main",
  });
  await click(
    `#workspaces [data-action="workspace-close"][data-id="${root.space}"]`,
  );
  await click(".pr-review");
  await changeChoice("#dialog .choice-trigger", extra.root);
  assert(
    new FormData(el("#dialog form")).get("root") === extra.root &&
      el("#dialog").open,
    "The multi-repo PR form submits the chosen checkout ID",
  );
  await click('#dialog [data-action="dismiss"]');
};
