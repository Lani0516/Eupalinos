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
  await until(() => el('[data-metric="context"]'), "Show real usage telemetry");
  assert(
    el('[data-metric="context"]').textContent.includes("35%") &&
      el('[data-metric="limit"]').textContent.includes("7d") &&
      el('[data-metric="tokens"]').textContent.includes("5.1K"),
    "Context, tokens and quota window use actual CLI telemetry",
  );
  assert(
    el("#chat-status").getBoundingClientRect().bottom <=
      el(".composer-box").getBoundingClientRect().top + 1,
    "Usage strip does not cover the prompt",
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
  await call("qa_zoom_key", { key: "=" });
  await call("qa_zoom_key", { key: "=" });
  await call("qa_zoom_key", { key: "=" });
  await delay(250);
  assert(
    el(".send").getBoundingClientRect().right <=
      el(".composer-box").getBoundingClientRect().right,
    "Send remains inside the composer at enlarged UI scale",
  );
  await call("qa_capture", { name: "ui-narrow" });
  await call("qa_zoom_key", { key: "0" });
  assert(
    !document.documentElement.classList.contains("model-drag-active"),
    "No drag state leaks after sorting or navigation",
  );
};
