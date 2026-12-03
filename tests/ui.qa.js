// Runs in the isolated native WKWebView with fixture CLIs and disposable repos.
window.qaUI = async ({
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
  const key = (node, key, options = {}) =>
    node.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...options,
      }),
    );
  const paste = (node, files = [], plain = "", html = "") => {
    const transfer = new DataTransfer();
    for (const file of files) transfer.items.add(file);
    if (plain) transfer.setData("text/plain", plain);
    if (html) transfer.setData("text/html", html);
    node.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      }),
    );
  };
  const changed = (node) =>
    node.dispatchEvent(new Event("input", { bubbles: true }));
  async function captureSettled(name) {
    // Give the native snapshot a settled frame and hold it until WebKit has sampled it.
    await Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().endTime < Infinity)
        .map((a) => a.finished),
    );
    await delay(80);
    await call("qa_capture", { name });
    await delay(200);
  }
  const saved = async () =>
    JSON.parse(
      (await call("state")).settings.find((s) => s.key === "model_presets")
        ?.value || "[]",
    );
  if (again) {
    await until(() => el("#prompt"), "Restore the polished composer");
    assert(
      el("#prompt").value.includes("Keep this attachment draft") &&
        el("#composer .inline-attachment") &&
        el("#composer .chip img"),
      "Draft text and inline image references survive relaunch",
    );
    assert(
      (await saved())[0].model === "gpt-6.2-sol",
      "Reordered model presets survive relaunch",
    );
    await click(".attachment-open");
    await until(
      () => el(".attachment-preview img")?.naturalWidth > 0,
      "Restored attachment preview loads from the worktree",
    );
    assert(true, "Full image previews remain available after relaunch");
    return;
  }
  await until(() => el(".guide-card"), "Open the first-run guide");
  await delay(220);
  await call("qa_capture", { name: "first-run" });
  await click('[data-x="finish"]');
  assert(
    el(".home-sources button") &&
      getComputedStyle(el("#right-pane")).visibility === "hidden" &&
      !el('#tabs [data-action="right"]') &&
      el('#nav [data-action="home"]').getAttribute("aria-current") === "page",
    "Home dedicates its content area to projects and exposes its current navigation state",
  );
  await captureSettled("home-welcome");
  await call("repo_add", { path: dir + "/fixture" });
  await call("setting", { key: "codex", value: dir + "/fixture-agent" });
  const presets = ["gpt-6.2-astra", "gpt-6.2-sol"].map((model) => ({
    id: crypto.randomUUID(),
    provider: "codex",
    model,
    effort: "max",
    speed: "fast",
  }));
  await call("setting", {
    key: "model_presets",
    value: JSON.stringify(presets),
  });
  await action("preferences");
  await click('[data-page="appearance"]');
  await click('[data-choice="theme"][data-value="slate"]');
  await click('[data-x="back"]');
  await click('#nav [data-action="create"]');
  await until(
    () => el(".base-trigger") && !el(".base-trigger").disabled,
    "Creation is ready",
  );
  const draft = el('[name="draft"]');
  assert(
    draft.isContentEditable && document.activeElement === draft,
    "New workspace opens a focused rich prompt",
  );
  text(draft, "Verify inline attachments before after");
  draft.setSelectionRange("Verify inline attachments before ".length);
  const imageBytes = Uint8Array.from(atob(await call("qa_sample_image")), (c) =>
    c.charCodeAt(0),
  );
  const image = (name) => new File([imageBytes], name, { type: "image/png" });
  paste(draft, [image("navigation.png"), image("model-picker.png")]);
  await until(
    () => el("#dialog .chip img") && !el('#dialog [type="submit"]').disabled,
    "Prepare both images",
  );
  assert(
    draft.querySelectorAll(".inline-attachment").length === 2 &&
      draft.value.startsWith("Verify inline attachments before ") &&
      draft.value.endsWith("after"),
    "Multiple pasted images appear at the original caret, preserving surrounding text",
  );
  assert(
    el("#dialog .attachments").querySelectorAll(".chip").length === 2,
    "Both images have previews and independent remove actions",
  );
  draft.editor.insertText("between ");
  assert(
    draft.value.includes("between after"),
    "Typing continues immediately after pasted attachments",
  );
  const value = draft.value;
  // Native undo transactions close at the run-loop boundary between real user
  // gestures. Keep typing, paste and undo in separate turns of the event loop.
  await delay(60);
  paste(
    draft,
    [],
    "<plain-text>",
    '<img src="x" onerror="window.badPaste=true">',
  );
  assert(
    draft.value.includes("<plain-text>") &&
      !draft.querySelector("[onerror]") &&
      !window.badPaste,
    "Rich clipboard HTML is pasted as literal text",
  );
  await delay(60);
  document.execCommand("undo");
  await delay(0);
  changed(draft);
  assert(
    draft.value === value,
    "Native undo reverses plain-text paste without losing attachments",
  );
  assert(
    [...draft.querySelectorAll(".inline-attachment")].every(
      (n) => n.contentEditable === "false",
    ),
    "WebKit keeps attachment tokens atomic after paste and undo",
  );
  key(draft, "z", { metaKey: true, shiftKey: true });
  assert(
    draft.value.includes("<plain-text>") &&
      draft.querySelectorAll(".inline-attachment").length === 2,
    "Command-Shift-Z restores pasted text alongside atomic attachments",
  );
  key(draft, "z", { metaKey: true });
  assert(draft.value === value, "Command-Z returns to the exact draft");
  paste(draft, [], "Research notes\n".repeat(500));
  await until(
    () =>
      el("#dialog .chips").children.length === 3 &&
      !el('#dialog [type="submit"]').disabled,
    "Stage a long text paste",
  );
  assert(
    draft.querySelectorAll(".inline-attachment").length === 3,
    "Long pasted text becomes an inline text attachment in a new workspace",
  );
  const stagedDraft = draft.value;
  key(draft, "Enter", { isComposing: true, keyCode: 229 });
  draft.dispatchEvent(
    new CompositionEvent("compositionstart", { bubbles: true }),
  );
  key(draft, "Enter");
  draft.dispatchEvent(
    new CompositionEvent("compositionend", { bubbles: true, data: "" }),
  );
  assert(el("#dialog").open, "IME confirmation does not create a workspace");
  await call("qa_capture", { name: "workspace-paste" });
  const previewFocus = document.activeElement;
  await click("#dialog .attachment-open");
  await until(
    () => el(".attachment-preview img")?.naturalWidth > 0,
    "Preview a staged image",
  );
  await delay(220);
  await call("qa_capture", { name: "attachment-preview" });
  // WKWebView completes its snapshot asynchronously after the capture request.
  await delay(250);
  el(".attachment-preview").close();
  await until(() => !el(".attachment-preview"), "Close the image preview");
  assert(
    document.activeElement === previewFocus,
    "Closing an image preview restores the previous keyboard focus",
  );
  text(el('[name="name"]'), "Clipboard review");
  text(el('[name="branch"]'), "main");
  await click('#dialog [type="submit"]');
  await until(() => !el("#dialog .dialog-error").hidden, "Show creation error");
  assert(
    draft.value === stagedDraft && el("#dialog .chips").children.length === 3,
    "A failed creation preserves the inline draft and all staged files",
  );
  key(el(".branch-search input"), "Escape");
  text(el('[name="branch"]'), "topic/clipboard-review");
  await click('#dialog [type="submit"]');
  await until(
    async () =>
      el("#prompt") &&
      !(await call("active")).length &&
      el("#view").textContent.includes('"image_files"'),
    "First agent turn receives pasted images",
  );
  const state = await call("state"),
    chat = state.chats.find((c) => c.model === "gpt-6.2-astra");
  const history = await call("history", { chat: chat.id });
  const receipt = history.find(
    (m) => m.role === "assistant" && m.body.includes('"image_files"'),
  );
  const received = JSON.parse(receipt.body);
  assert(
    received.images === 2 &&
      received.image_files &&
      received.files.length === 3 &&
      received.files.every(Boolean),
    "The actual CLI receives two --image paths and all three real worktree files",
  );
  assert(
    received.prompt.indexOf("before") <
      received.prompt.indexOf("@.context/attachments/") &&
      received.prompt.lastIndexOf("@.context/attachments/") <
        received.prompt.indexOf("after"),
    "Agent prompt preserves attachment order within the message",
  );
  assert(
    !el("#prompt").value && !el("#composer .chip"),
    "Successful first send clears submitted attachments",
  );
  await until(
    () =>
      el('[data-metric="context"]') &&
      el(".usage-plan")?.textContent.includes("Pro 200"),
    "Show turn telemetry and the active subscription",
  );
  const usage = el("#chat-status");
  const modelControl = el(".compose-foot .model-control");
  assert(
    modelControl.textContent.includes("GPT-6.2 Astra") &&
      modelControl.querySelector(".lucide-zap") &&
      !modelControl.textContent.includes("Fast") &&
      !modelControl.querySelector("img") &&
      modelControl.getAttribute("aria-label").includes("Fast") &&
      [...el(".compose-foot").querySelectorAll("button")]
        .map((b) => b.dataset.action)
        .join(" ") === "agent-options plan toggle-usage attach-menu send",
    "The composer keeps its model and effort legible and groups the icon controls beside Send",
  );
  const zhUsage = document.documentElement.lang === "zh-Hant";
  assert(
    el('[data-metric="context"]').textContent.includes("35%") &&
      el('[data-metric="limit"]').textContent.includes(
        zhUsage ? "7 天" : "7d",
      ) &&
      el('[data-metric="context"]').textContent.includes("291.1k / 828.4k") &&
      el('[data-metric="tokens"]').textContent.includes("5.1k") &&
      usage.querySelectorAll("[data-window]").length === 1 &&
      !usage.querySelector('[data-window="300"]'),
    "Context counts, tokens and the single weekly Pro quota use actual CLI telemetry",
  );
  assert(
    usage.offsetHeight <= 56 &&
      usage.querySelectorAll('button[data-action="usage-page"]').length === 1,
    "The four columns share one compact band with one keyboard stop for details",
  );
  const usageDetails = usage.querySelector('[data-action="usage-page"]');
  usageDetails.focus();
  assert(
    document.activeElement === usageDetails &&
      el('[data-metric="limit"]').textContent.includes("60%") &&
      usageDetails.title.includes("291,100") &&
      usageDetails.title.includes("828,400"),
    "The focusable summary labels quota use and retains exact context counts",
  );
  const manage = usage.querySelector('[data-action="manage-usage"]');
  manage.focus();
  assert(
    document.activeElement === manage &&
      (await call("manage_usage", { provider: manage.dataset.provider })) ===
        "https://chatgpt.com/settings/usage",
    "The signed-in account has a keyboard-accessible link to provider usage",
  );
  assert(
    el("#chat-status").getBoundingClientRect().bottom <=
      el(".composer-box").getBoundingClientRect().top + 1,
    "Usage strip does not cover the prompt",
  );
  const claudeChat = await call("new_chat", {
    root: chat.root,
    provider: "claude",
  });
  await click('[data-metric="limit"]');
  await until(
    () => el(".usage-table tbody")?.textContent.includes("Codex"),
    "Open usage details from the inline quota",
  );
  await click('[data-x="back"]');
  await click(`[data-action="switch-chat"][data-id="${claudeChat}"]`);
  await until(
    () => el(".usage-plan")?.textContent === "Max",
    "Read the Claude subscription in its own workspace",
  );
  assert(
    el('[data-window="300"]')?.textContent.includes("0%") &&
      el('[data-window="10080"]')?.textContent.includes("46%") &&
      !el('[data-metric="context"]') &&
      !el('[data-metric="tokens"]'),
    "A fresh Max chat shows both reported windows, including zero usage",
  );
  await click(`[data-action="switch-chat"][data-id="${chat.id}"]`);
  await until(
    () =>
      el(".usage-plan")?.textContent === "Pro 200" &&
      !el('[data-window="300"]'),
    "Returning to Codex restores its weekly-only account",
  );
  const split = el("#split-right"),
    inspector = el("#inspector");
  const initialWidth = inspector.clientWidth;
  split.focus();
  key(split, "ArrowLeft");
  await until(
    () =>
      inspector.clientWidth > initialWidth &&
      Number(split.getAttribute("aria-valuenow")) === inspector.clientWidth,
    "Resize the inspector from its keyboard separator",
  );
  assert(
    document.activeElement === split &&
      localStorage.getItem("rightSize") === String(inspector.clientWidth),
    "Resizing leaves keyboard focus in place and saves the visible width",
  );
  split.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  await until(
    () =>
      inspector.clientWidth === initialWidth &&
      !localStorage.getItem("rightSize"),
    "Reset the inspector to its responsive width",
  );
  const splitterFrame = split.getBoundingClientRect();
  const pointer = {
    x: splitterFrame.right + 1,
    y: splitterFrame.top + 120,
  };
  for (const [phase, dx] of [
    ["down", 0],
    ["drag", -24],
    ["up", -24],
  ]) {
    await call("qa_mouse_event", { phase, x: pointer.x + dx, y: pointer.y });
    await delay(50);
  }
  assert(
    inspector.clientWidth === initialWidth + 24 &&
      !el("#layout").classList.contains("resizing"),
    "Native pointer dragging moves the divider by the pointer distance and releases capture",
  );
  split.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  const dockSplit = el("#term-resize"),
    oldDock = el("#dock").clientHeight;
  key(dockSplit, "ArrowDown");
  await until(
    () => el("#dock").clientHeight < oldDock,
    "Resize the terminal vertically",
  );
  dockSplit.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));

  await click('#nav [data-action="home"]');
  await until(
    () =>
      el(".home-row[data-action=space]") && !el("#tabs [data-action=right]"),
    "Open the workspace overview",
  );
  assert(
    el(".home-repo").title.includes("/fixture") &&
      el(".home-row[data-action=space] small").textContent.includes(
        "topic/clipboard-review",
      ),
    "The overview identifies each workspace by branch and each repository by path",
  );
  await captureSettled("home-overview");
  await click("#brand [data-action=search]");
  const query = el("#query");
  assert(
    document.activeElement === query &&
      el("#results").querySelectorAll("section").length === 2,
    "Quick search opens on its query and groups recent workspaces separately from commands",
  );
  await captureSettled("workspace-search");
  text(query, "no-workspace-or-command-matches-this");
  await click("#results [data-clear]");
  assert(
    !query.value && document.activeElement === query,
    "Clearing empty results restores recent items and query focus",
  );
  text(query, "topic/clipboard-review");
  key(query, "Enter", { isComposing: true, keyCode: 229 });
  assert(
    el("#dialog").open && document.activeElement === query,
    "IME confirmation stays in the quick-search field",
  );
  key(query, "ArrowDown");
  assert(
    document.activeElement.dataset.root === chat.root,
    "Arrow navigation reaches the matching checkout",
  );
  document.activeElement.click();
  await until(
    () =>
      el("#prompt") &&
      !el("#dialog").open &&
      getComputedStyle(el("#right-pane")).visibility === "visible",
    "Search returns to the workspace and restores its inspector",
  );

  // Exercise overflow with a long real message in the disposable chat.
  const longPrompt = Array.from(
    { length: 45 },
    (_, i) => "Workspace review " + (i + 1),
  ).join("\n");
  text(el("#prompt"), longPrompt);
  await action("send");
  await until(
    () =>
      el(".thread")?.textContent.includes("Workspace review 45") &&
      el(".message.assistant:last-child")?.textContent.includes(
        "Workspace review complete.",
      ) &&
      el('.thread [data-action="older"]') &&
      !el(".run-clock"),
    "Render a scrollable chat turn",
  );
  el(".thread > :first-child").scrollIntoView({ block: "start" });
  await until(
    () => !el("#latest-message").hidden,
    "Reveal the latest-message shortcut when reading history",
  );
  const firstUser = () =>
    [...document.querySelectorAll(".thread .message.user")].find((node) =>
      node.textContent.startsWith("Workspace review 1"),
    );
  const beforePrepend = firstUser().getBoundingClientRect().top;
  await click('.thread [data-action="older"]');
  await until(
    () =>
      el(".thread .message.user").textContent.includes(
        "Verify inline attachments",
      ),
    "Retrieve the previous turn",
  );
  assert(
    Math.abs(firstUser().getBoundingClientRect().top - beforePrepend) < 2,
    "Loading earlier turns preserves the visible message position",
  );
  const readingAt = el(".thread > :first-child").getBoundingClientRect().top;
  await action("toggle-usage");
  await delay(80);
  assert(
    !el("#latest-message").hidden &&
      Math.abs(
        el(".thread > :first-child").getBoundingClientRect().top - readingAt,
      ) < 70,
    "Resizing the composer while reading history keeps earlier messages in view",
  );
  await action("toggle-usage");
  await click("#latest-message");
  await until(
    () =>
      el("#latest-message").hidden && document.activeElement === el("#prompt"),
    "Return to the latest message and resume typing",
  );

  const input = el("#prompt");
  input.focus();
  paste(input, [
    new File([new Uint8Array(8 * 1024 * 1024 + 1)], "oversized.txt", {
      type: "text/plain",
    }),
  ]);
  assert(
    el("#composer .attachment-error").textContent.includes("8 MiB") &&
      !el("#composer .chip"),
    "Oversized files are rejected before upload without changing the draft",
  );
  paste(input, [
    new File(["%PDF fixture"], "document.pdf", { type: "application/pdf" }),
  ]);
  await until(
    () =>
      el("#composer .attachment-error")?.textContent.includes("document.pdf") &&
      !el("#composer .chip"),
    "Reject unsupported binary files",
  );
  assert(!input.value.trim(), "Rejected files leave no orphaned inline token");
  const dropped = new DataTransfer();
  for (let i = 0; i < 9; i++)
    dropped.items.add(
      new File([`note ${i}`], `note-${i}.txt`, { type: "text/plain" }),
    );
  const dropEvent = new DragEvent("drop", {
    dataTransfer: dropped,
    bubbles: true,
    cancelable: true,
  });
  input.dispatchEvent(dropEvent);
  await until(
    () =>
      document.querySelectorAll("#composer .chip").length === 8 &&
      !el('#composer .chip[aria-busy="true"]'),
    "Prepare the maximum attachment set",
  );
  assert(
    dropEvent.defaultPrevented &&
      el("#composer .attachment-error") &&
      input.querySelectorAll(".inline-attachment").length === 8,
    "File drops stay in the composer and reject the ninth file while keeping eight usable attachments",
  );
  for (let i = 0; i < 8; i++)
    await click('#composer .chip [data-clip-action="remove"]');
  await click("#composer [data-clear-error]");
  text(input, "Keep this attachment draft ");
  input.focus();
  input.setSelectionRange(input.value.length);
  paste(input, [
    image("A detailed screenshot of the navigation and model controls.png"),
  ]);
  await until(
    () =>
      el("#composer .chip img") && !el('.send[data-action="send"]').disabled,
    "Attach an image to the follow-up",
  );
  assert(
    el("#composer .inline-attachment").textContent.includes("#1"),
    "Image numbering restarts for the next message",
  );
  const beforeRemove = input.value;
  await click('#composer .chip [data-clip-action="remove"]');
  assert(
    !el("#composer .chip") && !el("#composer .inline-attachment"),
    "Removing an attachment removes its inline reference and thumbnail",
  );
  input.focus();
  document.execCommand("undo");
  await delay(0);
  changed(input);
  assert(
    input.value === beforeRemove && el("#composer .chip img"),
    "Undo restores both the attachment and its inline reference: " +
      JSON.stringify({
        sameEditor: input === el("#prompt"),
        before: beforeRemove,
        after: input.value,
        visible: el("#prompt").value,
        images: document.querySelectorAll("#composer .chip img").length,
      }),
  );
  const sameEditor = el("#prompt");
  await action("plan");
  assert(
    el("#prompt") === sameEditor && sameEditor.value === beforeRemove,
    "Changing mode preserves the editor, caret and native undo history",
  );
  input.dispatchEvent(
    new CompositionEvent("compositionstart", { bubbles: true }),
  );
  key(input, "Enter", { isComposing: true, keyCode: 229 });
  input.dispatchEvent(
    new CompositionEvent("compositionend", { bubbles: true, data: "" }),
  );
  assert(
    input.value === beforeRemove && !(await call("active")).length,
    "IME confirmation in a follow-up keeps the draft without sending it",
  );
  // Exercise a real backend rejection after the composer has cleared the send.
  const rejectedDraft = beforeRemove + "x".repeat(96 * 1024);
  text(input, rejectedDraft);
  await action("send");
  await until(
    () => el("#toast").textContent.includes("96 KiB"),
    "Restore an unsuccessful send",
  );
  assert(
    el("#prompt").value === rejectedDraft &&
      el("#composer .inline-attachment") &&
      el("#composer .chip img") &&
      !el('#composer [data-action="send"]').disabled,
    "A failed send restores editable attachment tokens and previews for retry",
  );
  text(input, beforeRemove);
  await until(
    () => el("#toast").hidden,
    "Error notice clears before screenshots",
  );
  const retainedDraft = el("#prompt").value;
  assert(
    el("#latest-message").hidden &&
      el(".thread > :last-child").getBoundingClientRect().bottom <=
        el("#view").getBoundingClientRect().bottom + 1,
    "The latest reply stays in view as the attachment composer changes height",
  );
  await call("qa_capture", { name: "inline-composer" });
  await click("#composer .model-control");
  await until(() => el("#model-picker [data-preset]"), "Open saved models");
  const source = el(`[data-preset="${presets[0].id}"]`),
    destination = el(`[data-preset="${presets[1].id}"]`);
  const a = source.getBoundingClientRect(),
    b = destination.getBoundingClientRect();
  const start = { x: a.left + 32, y: a.top + a.height / 2 },
    finish = { x: b.left + 70, y: b.top + b.height * 0.8 };
  const mouse = async (phase, p) => {
    await until(
      async () => (await call("qa_mouse_event", { phase, ...p })) === 1,
      "Native pointer " + phase,
    );
    await delay(60);
  };
  const order = JSON.stringify(await saved());
  await mouse("down", start);
  await mouse("drag", finish);
  key(source, "Escape");
  await mouse("up", finish);
  assert(
    el("#model-picker[open]") &&
      !el(".model-drag-preview") &&
      !el(".model-drag-source") &&
      JSON.stringify(await saved()) === order,
    "Escape cancels a native drag without changing order or closing the picker",
  );
  await mouse("down", start);
  await mouse("drag", { x: start.x + 12, y: start.y + 6 });
  await mouse("drag", finish);
  assert(
    el(".model-drag-preview") && el(".model-drag-source") && el(".drop-target"),
    "Native drag lifts a complete model block and leaves a ghost with a visible landing line",
  );
  assert(
    getComputedStyle(el(".model-drag-source > *")).visibility === "hidden",
    "The source becomes an empty outlined placeholder while lifting",
  );
  await call("qa_capture", { name: "model-drag" });
  await mouse("up", finish);
  await until(
    async () => (await saved())[0].model === "gpt-6.2-sol",
    "Persist drag order",
  );
  assert(
    el("#model-picker[open]") && !el(".model-drag-preview"),
    "Dropping updates order without choosing a model or leaving a drag clone",
  );
  const first = el("#model-picker [data-preset]");
  first.focus();
  key(first, "ArrowDown", { altKey: true });
  await until(
    async () => (await saved())[0].model === "gpt-6.2-astra",
    "Keyboard model reorder",
  );
  key(document.activeElement, "ArrowUp", { altKey: true });
  await until(
    async () => (await saved())[0].model === "gpt-6.2-sol",
    "Keyboard model reorder back",
  );
  key(el("#model-picker input"), "Escape");
  await action("preferences");
  await click('[data-page="appearance"]');
  await click('[data-choice="theme"][data-value="light"]');
  await click('[data-x="back"]');
  assert(
    el("#prompt").value === retainedDraft,
    "Theme changes retain inline attachment drafts",
  );
  await call("qa_capture", { name: "ui-light" });
  await click("#brand [data-action=search]");
  await captureSettled("workspace-search-light");
  await action("dismiss");
  await call("qa_zoom_key", { key: "=" });
  await call("qa_zoom_key", { key: "=" });
  await call("qa_zoom_key", { key: "=" });
  await delay(250);
  assert(
    el(".send").getBoundingClientRect().right <=
      el(".composer-box").getBoundingClientRect().right,
    "Send remains inside the composer at enlarged UI scale",
  );
  const narrowUsage = el("#chat-status");
  const narrowBounds = narrowUsage.getBoundingClientRect();
  assert(
    narrowUsage.scrollWidth <= narrowUsage.clientWidth + 1 &&
      [...narrowUsage.querySelectorAll("[data-metric]")].every((metric) => {
        const bounds = metric.getBoundingClientRect();
        return (
          bounds.width > 0 &&
          bounds.left >= narrowBounds.left - 1 &&
          bounds.right <= narrowBounds.right + 1 &&
          metric.scrollWidth <= metric.clientWidth + 1
        );
      }),
    "Enlarged text keeps each usage metric readable inside the composer",
  );
  await call("qa_capture", { name: "ui-narrow" });
  await call("qa_zoom_key", { key: "0" });
  assert(
    !document.documentElement.classList.contains("model-drag-active"),
    "No drag state leaks after sorting or navigation",
  );
};
