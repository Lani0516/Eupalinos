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
    if (!(await call("qa_mouse_event", { phase, ...pos })))
      throw Error("Native pointer outside QA window");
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
  const changeSelect = async (s, v) => {
    const field = await get(s);
    if (![...field.options].some((o) => o.value === v && !o.disabled))
      throw Error("Missing " + s + " " + v);
    field.value = v;
    field.dispatchEvent(new Event("change", { bubbles: true }));
  };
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
  if (!el("#experience").hidden) await click('[data-x="finish"]');
  await call("repo_add", { path: dir + "/fixture" });
  await call("setting", { key: "codex", value: dir + "/fixture-agent" });
  await action("preferences");
  await click('[data-page="models"]');
  await press(`[data-add-model="${astra}"]`);
  await waitSaved((a) => a.length === 1);
  assert(
    !el('[data-add-model="hidden-model"]'),
    "Hidden catalog entries stay out of the settings library",
  );
  await changeSelect('[data-option="effort"]', "max");
  await waitSaved((a) => a[0].effort === "max");
  await changeSelect('[data-option="speed"]', "fast");
  await waitSaved((a) => a[0].speed === "fast");
  assert(
    !el('[data-option="speed"] option[value="ultrafast"]'),
    "Astra offers only the speeds advertised for this account",
  );
  await drag(`[data-add-model="${sol}"]`, '.preset-slot[data-slot="0"]');
  await waitSaved((a) => a[0]?.model === sol && a.length === 2);
  await changeSelect('[data-option="effort"]', "ultra");
  await waitSaved((a) => a[0].effort === "ultra");
  await changeSelect('[data-option="speed"]', "ultrafast");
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
  await changeSelect('[data-option="effort"]', "max");
  await waitSaved((a) => a[2].effort === "max");
  await changeSelect('[data-option="speed"]', "fast");
  await waitSaved((a) => a[2].speed === "fast");
  await press('[data-add-model="claude-sonnet-5-5"]');
  await waitSaved((a) => a.length === 4);
  assert(
    !el('[data-option="speed"] option[value="fast"]') &&
      !el('[data-option="effort"] option[value="max"]'),
    "Claude choices follow per-model capabilities",
  );
  await press('[data-edit="remove"]');
  await waitSaved((a) => a.length === 3);
  await press('[data-source="codex"]');
  await press('[data-slot="0"]');
  await call("qa_capture", { name: "model-presets" });
  await click('[data-x="back"]');
  await click('#nav [data-action="create"]');
  await until(
    () => el("#dialog[open] .model-control")?.textContent.includes("Ultrafast"),
    "First preset is the workspace default",
  );
  const draft = el('[name="draft"]');
  text(draft, "Draft survives model clicks");
  await press("#dialog .model-control");
  await press('#model-picker [data-page="catalog"]');
  await press(`#model-picker [data-model="${astra}"]`);
  await until(() => !el("#model-picker"), "Accept model row with the mouse");
  assert(
    el("#dialog").open &&
      el("#dialog .model-control").textContent.includes("Astra") &&
      draft.value === "Draft survives model clicks",
    "Clicking a model above the workspace dialog changes the selection and preserves the draft",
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
  await action("newchat");
  assert(
    el("#dialog .model-control").textContent.includes("Sol"),
    "A new chat uses the first preset after a per-chat switch",
  );
  await press("#dialog .model-control");
  await press(await preset(opus));
  await click("#dialog [type=submit]");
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
};
