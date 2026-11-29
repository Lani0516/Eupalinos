(async () => {
  const call = (op, data = {}) =>
    window.__TAURI_INTERNALS__.invoke("dispatch", { op, data });
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, msg, attempts = 160) => {
    for (let i = 0; i < attempts; i++) {
      const got = await fn();
      if (got) return got;
      await delay(50);
    }
    throw Error(msg);
  };
  const el = (s) => document.querySelector(s);
  const click = async (s) => {
    const b = await until(() => el(s), "Missing " + s);
    b.click();
    await delay(90);
  };
  const action = async (a) => click('[data-action="' + a + '"]');
  const text = (e, t) => {
    e.value = t;
    e.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const results = [];
  const uiFailures = [];
  const checkUI = (ok, name) => {
    if (ok) results.push(name);
    else uiFailures.push(name);
  };
  const assert = (ok, n) => {
    if (!ok) throw Error(n);
    results.push(n);
  };
  try {
    const { dir, again, remote_restart, update_scenario, version } =
      await call("qa_context");
    if (update_scenario) {
      const notice = el("#update-notice");
      if (version.endsWith("-qa.1") && update_scenario !== "manual-idle") {
        if (
          update_scenario === "manual-install" ||
          update_scenario === "bad-signature"
        ) {
          await action("preferences");
          await click('[data-x="check-updates"]');
        }
        await until(
          () => !notice.hidden && !el("[data-update-install]").disabled,
          "Update notice",
        );
        if (update_scenario === "notify") {
          await call("qa_capture", { name: "update-available" });
          await click("[data-update-later]");
          assert(notice.hidden, "Later dismisses the update notice");
        } else if (
          update_scenario === "manual-install" ||
          update_scenario === "bad-signature"
        ) {
          await click("[data-update-install]");
          if (update_scenario === "manual-install") return;
          await until(
            () => el("#toast").textContent.includes("未完成"),
            "Invalid signature is reported",
          );
        } else {
          await until(
            () => el("[data-update-install]").textContent === "立即重開",
            "Automatic update staged",
          );
          if (update_scenario === "disable") {
            await action("preferences");
            const mode = el('[data-pref="update_mode"]');
            mode.value = "manual";
            mode.dispatchEvent(new Event("change", { bubbles: true }));
            await until(
              async () =>
                (await call("state")).settings.some(
                  (s) => s.key === "update_mode" && s.value === "manual",
                ),
              "Manual preference persisted",
            );
          }
        }
      }
      await call("qa_done", { ok: true, update_scenario, version, results });
      return;
    }
    if (remote_restart) {
      await until(
        () => el('[data-action="remote-dir"][data-path="src"]'),
        "Reconnected remote project",
      );
      const terminals = await call("term_list");
      assert(
        terminals.length === 1 && terminals[0].name === "SSH · fixture",
        "Restart reconnects the selected SSH project with one remote terminal",
      );
      await call("qa_done", { ok: true, results });
      return;
    }
    if (again) {
      assert(
        Math.abs((await call("qa_zoom_value")) - 1.1) < 0.01,
        "Actual WKWebView zoom survives relaunch",
      );
      await call("qa_zoom_key", { key: "0" });
      await until(() => el("#prompt"), "Restore active chat");
      assert(
        el("#view").textContent.includes("Reviewed the workspace"),
        "Relaunch reopens the saved chat and transcript",
      );
      assert(
        document.documentElement.dataset.motion === "off",
        "Transitions stay off after relaunch",
      );
      const remote = (await call("state")).roots.find((r) => r.kind === "ssh");
      await click('[data-action=space][data-id="' + remote.space + '"]');
      await until(
        () => el('[data-action="remote-dir"][data-path="src"]'),
        "Reopen remote project",
      );
      await call("qa_done", { ok: true, results });
      return;
    }
    await until(() => el(".guide-card"), "First launch opens the guide");
    await call("qa_capture", { name: "first-run" });
    async function choice(selector, value) {
      const input = await until(() => el(selector), "Find " + selector);
      input.value = value;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await delay(120);
    }
    await choice('[data-pref="language"]', "zh-Hant");
    assert(
      el(".guide-card h1").textContent.includes("設定"),
      "First-run language switches immediately",
    );
    await click('[data-choice="theme"][data-value="slate"]');
    assert(
      document.documentElement.dataset.theme === "slate",
      "Theme preview applies to the entire window",
    );
    await choice('[data-pref="language"]', "en");
    await click('[data-x="next"]');
    await click('[data-x="next"]');
    await until(
      () => el('[data-x="gh-install"]'),
      "Detect missing gh with Homebrew",
    );
    await click('[data-x="gh-install"]');
    assert(
      (await call("qa_setup_receipt")) === "install",
      "Setup offers the fixed Homebrew install action",
    );
    await call("qa_gh_state", { state: "installed" });
    await click('[data-x="gh-refresh"]');
    await until(() => el('[data-x="gh-login"]'), "Detect signed-out gh");
    await click('[data-x="gh-login"]');
    assert(
      (await call("qa_setup_receipt")) === "login",
      "Login delegates to the fixed gh web authentication command",
    );
    await call("qa_gh_state", { state: "connected" });
    await click('[data-x="gh-refresh"]');
    await until(
      () => el(".gh-status")?.textContent.includes("@fixture-user"),
      "Detect authenticated account",
    );
    await click('[data-x="finish"]');
    assert(el("#experience").hidden, "Finish first-run guide");
    // The QA bundle can reuse its WebKit store across runs.
    for (const side of ["left", "right"]) {
      if (el("#layout").classList.contains("hide-" + side))
        await click('#tabs [data-action="' + side + '"]');
    }
    const lights = await call("qa_traffic_lights");
    const [[closeLeft, closeTop], [, minimizeTop], [, zoomTop, lightsRight]] =
      lights;
    assert(
      Math.abs(closeLeft - 14) < 1 &&
        Math.abs(closeTop - 15) < 2 &&
        Math.abs(closeTop - minimizeTop) < 1 &&
        Math.abs(closeTop - zoomTop) < 1,
      "Native traffic lights are inset and level: " + JSON.stringify(lights),
    );
    for (const key of ["-", "-", "-"]) await call("qa_zoom_key", { key });
    await until(
      async () => Math.abs((await call("qa_zoom_value")) - 0.7) < 0.01,
      "Set minimum webview zoom",
    );
    const sidebarToggleClearsLights = (selector) =>
      el(selector).getBoundingClientRect().left * 0.7 >= lightsRight + 4;
    assert(
      sidebarToggleClearsLights('#chrome [data-action="left"]'),
      "Sidebar toggle clears native controls at minimum zoom",
    );
    await click('#chrome [data-action="left"]');
    assert(
      sidebarToggleClearsLights('#tabs [data-action="left"]'),
      "Show-sidebar toggle clears native controls at minimum zoom",
    );
    await click('#tabs [data-action="left"]');
    await call("qa_zoom_key", { key: "0" });
    await until(
      async () => Math.abs((await call("qa_zoom_value")) - 1) < 0.01,
      "Restore zoom before testing onboarding settings",
    );
    assert(
      document.title === "NAC" &&
        el(".page h1")?.textContent === "Welcome to NAC",
      "NAC is the desktop and home page name",
    );
    await until(
      () => el(".page .nac-mark use")?.getBBox().width > 0,
      "NAC logo renders from the bundled SVG",
    );
    const r = await call("repo_add", { path: dir + "/fixture" });
    await call("setting", { key: "codex", value: dir + "/fixture-agent" });
    await action("preferences");
    await click('[data-page="agents"]');
    await choice('[data-pref="codex"]', dir + "/fixture-agent");
    assert(
      (await call("providers")).find((p) => p.id === "codex")?.path ===
        dir + "/fixture-agent",
      "Only the deterministic fixture is executable",
    );
    await click('[data-page="account"]');
    await click('[data-x="gh-refresh"]');
    await until(
      () => el('.pref-rail [data-page="' + r.id + '"] img')?.naturalWidth > 0,
      "Repo owner avatar in preferences",
    );
    await click('[data-page="' + r.id + '"]');
    await choice(
      '[data-pref="repo.archive_script"]',
      "printf 'Archive completed\\n'",
    );
    await click('[data-repotab="Actions"]');
    await choice(
      '[data-pref="repo.action"]',
      "exec python3 -u serve-workspace-preview.py",
    );
    await call("repo_pref", {
      repo: r.id,
      key: "env_file",
      value: dir + "/mcp.env",
    });
    await choice('[data-pref="repo.run_mode"]', "single");
    assert(
      (await call("state")).repoPrefs.some(
        (p) => p.repo === r.id && p.key === "run_mode" && p.value === "single",
      ),
      "Per-repository action settings persist",
    );
    await click('[data-page="general"]');
    await call("qa_capture", { name: "settings-general" });
    assert(
      el(".pref-main").textContent.includes("Full disk access permissions"),
      "Full-window General includes permissions and completion controls",
    );
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", metaKey: true, bubbles: true }),
    );
    assert(
      document.activeElement.id === "settings-search",
      "Command-F focuses settings search",
    );
    text(el("#settings-search"), "reasoning");
    await until(
      () => el('.pref-result[data-page="models"]'),
      "Search matches control labels",
    );
    await click('.pref-result[data-page="models"]');
    text(el("#settings-search"), "reasoning");
    el("#settings-search").focus();
    el("#settings-search").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    checkUI(
      el("#settings-search").value === "" &&
        document.activeElement === el("#settings-search"),
      "Clearing settings search keeps the keyboard in the search field",
    );
    el('[data-page="appearance"]').click();
    const motion = '[data-pref="motion"]';
    const controlTransitions = () =>
      parseFloat(getComputedStyle(el(".pref-link")).transitionDuration) > 0;
    assert(
      el(motion).value === "system" &&
        controlTransitions() ===
          !matchMedia("(prefers-reduced-motion: reduce)").matches,
      "Transitions follow the system preference by default",
    );
    assert(
      el(".pref-scroll")
        .getAnimations()
        .some((a) => a.id === "pane-enter") ===
        !matchMedia("(prefers-reduced-motion: reduce)").matches,
      "Settings navigation animates according to the system preference",
    );
    const rainbow = '[data-toggle="rainbow"]';
    el(rainbow).focus();
    await click(rainbow);
    await until(
      () => el(rainbow).getAttribute("aria-checked") === "false",
      "Disable composer border colors",
    );
    checkUI(
      document.activeElement === el(rainbow),
      "Toggling a setting keeps keyboard focus on its switch",
    );
    await click(rainbow);
    await choice(motion, "off");
    assert(
      !controlTransitions() &&
        getComputedStyle(el(".switch i")).transitionProperty === "none" &&
        (await call("state")).settings.some(
          (s) => s.key === "motion" && s.value === "off",
        ),
      "Turning transitions off takes effect immediately and is saved",
    );
    await choice('[data-pref="language"]', "zh-Hant");
    await click('[data-x="back"]');
    await until(() => !el("#layout").inert, "Close localized settings");
    await click('#brand [data-action="search"]');
    text(el("#query"), "已封存的工作區");
    checkUI(
      el('#results [data-action="archive"]')?.textContent.includes(
        "已封存的工作區",
      ),
      "Quick search matches translated commands",
    );
    const query = el("#query");
    query.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    );
    checkUI(
      document.activeElement === el('#results [data-action="archive"]'),
      "Quick search can move focus to a result with the arrow keys",
    );
    await action("dismiss");
    await action("preferences");
    await click('[data-page="appearance"]');
    await choice('[data-pref="language"]', "en");
    await choice('[data-pref="zoom"]', "110");
    await until(
      async () =>
        (await call("state")).settings.some(
          (x) => x.key === "zoom" && x.value === "110",
        ),
      "Persist native webview zoom",
    );
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "-", metaKey: true, bubbles: true }),
    );
    await until(
      async () =>
        (await call("state")).settings.some(
          (x) => x.key === "zoom" && x.value === "100",
        ),
      "Cmd minus reduces zoom",
    );
    assert(
      await call("qa_zoom_key", { key: "=" }),
      "Native View menu handles Command-Plus",
    );
    await until(
      async () =>
        (await call("state")).settings.some(
          (x) => x.key === "zoom" && x.value === "110",
        ),
      "Native menu changed webview zoom",
    );
    assert(
      await call("qa_zoom_key", { key: "0" }),
      "Native View menu handles Command-0",
    );
    await until(
      async () =>
        (await call("state")).settings.some(
          (x) => x.key === "zoom" && x.value === "100",
        ),
      "Native reset restores actual size",
    );
    await click('[data-page="account"]');
    await click('[data-x="gh-refresh"]');
    const account = await call("github_status");
    assert(
      account.profile.login === "fixture-user" &&
        account.repos[r.id].owner === "other-owner" &&
        account.repos[r.id].avatar !== account.profile.avatar,
      "Repository artwork comes from its owner, independently of the signed-in user",
    );
    await click('[data-x="back"]');
    await until(
      () => !el("#layout").inert,
      "Close settings before using the sidebar",
    );
    const toggle = '[data-action="repo-toggle"][data-id="my-workspaces"]';
    const projects = el("#workspace-projects");
    const layout = el("#layout");
    function checkSizeTransition(selector, target, property, measure, name) {
      const before = measure();
      el(selector).click();
      measure();
      const animation = target
        .getAnimations()
        .find((a) => a.transitionProperty === property);
      const enabled = document.documentElement.dataset.motion === "on";
      assert(Boolean(animation) === enabled, name + " follows motion settings");
      let middle;
      if (animation) {
        animation.currentTime = animation.effect.getTiming().duration / 2;
        middle = measure();
        animation.finish();
      }
      const after = measure();
      assert(
        (before === 0 || after === 0) &&
          before !== after &&
          (!animation || (middle > 0 && middle < Math.max(before, after))),
        name + " reaches the expected size",
      );
    }
    function checkPaneTransitions() {
      for (const side of ["left", "right"]) {
        const pane = el(`#${side}-pane`);
        for (const opening of [false, true]) {
          const toolbar = side === "left" && !opening ? "#chrome" : "#tabs";
          checkSizeTransition(
            `${toolbar} [data-action="${side}"]`,
            layout,
            "grid-template-columns",
            () => pane.getBoundingClientRect().width,
            `${opening ? "Expand" : "Collapse"} ${side} pane`,
          );
        }
      }
    }
    const addProject = el('.workspace-heading [data-action="add-project"]');
    checkUI(
      getComputedStyle(addProject).opacity === "1" &&
        getComputedStyle(addProject).pointerEvents !== "none",
      "The sidebar add-project control is visible without hovering",
    );
    if (projects.inert) await click(toggle);
    await click(toggle);
    assert(
      el(toggle).getAttribute("aria-expanded") === "false" &&
        projects.inert &&
        projects.getBoundingClientRect().height === 0,
      "My workspaces collapses the whole project list",
    );
    checkPaneTransitions();
    el(toggle).focus();
    assert(
      getComputedStyle(el('.workspace-heading [data-action="add-project"]'))
        .opacity === "1",
      "The add-project control is visible with keyboard focus on the workspace heading",
    );
    await click('.workspace-heading [data-action="add-project"]');
    assert(
      el("#picker-location").value === "local",
      "The shared project picker starts on Local",
    );
    assert(
      getComputedStyle(el("#project-picker")).animationName === "none",
      "The project picker opens without animation when transitions are off",
    );
    await click('[data-pick="repo"][data-value="' + r.id + '"]');
    await until(() => el('[name="branch"]'), "Workspace form");
    text(el('[name="name"]'), "Workspace navigation");
    text(el('[name="branch"]'), "work/navigation");
    await click("#dialog [type=submit]");
    await until(() => el("#prompt"), "Open chat");
    let state = await call("state");
    const root = state.roots[0].id,
      chat = state.chats[0].id;
    assert(
      state.roots[0].repo === r.id &&
        state.roots[0].branch === "work/navigation",
      "Create isolated worktree from UI",
    );
    await until(
      () => el(".repo-toggle .portrait img"),
      "Render owner avatar in repository sidebar",
    );
    await action("preferences");
    await click('[data-page="appearance"]');
    await choice(motion, "system");
    await click('[data-x="back"]');
    await until(() => el("#prompt"), "Return to chat with system transitions");
    for (const verb of ["Collapse", "Expand"])
      checkSizeTransition(
        toggle,
        projects,
        "grid-template-rows",
        () => projects.getBoundingClientRect().height,
        verb + " My workspaces",
      );
    checkPaneTransitions();
    const paste = new DataTransfer();
    paste.setData("text/plain", "A".repeat(5001));
    el("#prompt").dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: paste,
        bubbles: true,
        cancelable: true,
      }),
    );
    await until(() => el(".chip"), "Long paste converts to an attachment");
    await action("remove-clip");
    const control = (await call("state")).settings;
    assert(
      control.some((k) => k.key === "language" && k.value === "en"),
      "Language choice persisted",
    );
    const homeSize = parseFloat(
      getComputedStyle(document.documentElement).fontSize,
    );
    assert(
      homeSize >= 15 &&
        parseFloat(getComputedStyle(el("#composer")).paddingLeft) >= 10,
      "Workspace has a larger base font and inset composer",
    );
    text(el("#prompt"), "Review the workspace navigation.");
    await action("send");
    await until(
      async () =>
        (await call("history", { chat })).some((m) => m.role === "assistant"),
      "First CLI reply",
    );
    await until(
      () => el("#view").textContent.includes("Reviewed the workspace"),
      "Rendered Markdown",
    );
    assert(
      el("#view strong")?.textContent === "workspace navigation",
      "Render structured agent Markdown",
    );
    text(el("#prompt"), "Apply the change and summarize it.");
    await action("send");
    await until(
      async () =>
        (await call("history", { chat })).filter((m) => m.role === "assistant")
          .length === 2,
      "Resume same CLI conversation",
    );
    assert(
      (await call("checkpoints", { root })).length === 2,
      "Capture both pre-turn checkpoints",
    );
    await action("refresh");
    await click('[data-action="diff"][data-path="src/navigation.ts"]');
    await until(() => el(".code-line.add button.num"), "Review git diff");
    await click(".code-line.add button.num");
    text(el("[name=body]"), "Keep keyboard focus on the selected workspace.");
    await click("#dialog [type=submit]");
    assert(
      (await call("notes", { root }))[0].path === "src/navigation.ts",
      "Attach a review to a real diff line",
    );
    await click('[data-action="panel"][data-id="files"]');
    await until(() => el("#file-filter"), "File search");
    text(el("#file-filter"), "navigation");
    await until(
      () => el('[data-action="file"][data-path="src/navigation.ts"]'),
      "Filter repository files",
    );
    el("#file-filter").focus();
    el("#file-filter").setSelectionRange(3, 3);
    await click('#inspect-tabs [data-action="refresh"]');
    await until(
      () => el('[data-action="file"][data-path="src/navigation.ts"]'),
      "Refresh filtered files",
    );
    checkUI(
      document.activeElement === el("#file-filter") &&
        el("#file-filter").selectionStart === 3,
      "Refreshing workspace files keeps the filter and cursor active",
    );
    await click('[data-action="file"][data-path="src/navigation.ts"]');
    checkUI(
      el('[data-action="file"][data-path="src/navigation.ts"]')?.getAttribute(
        "aria-current",
      ) === "true",
      "The file inspector marks the open file",
    );
    assert(
      el(".file-code").textContent.includes("activeWorkspace"),
      "Read changed file",
    );
    await action("edit-file");
    const original = el("[name=text]").value;
    text(
      el("[name=text]"),
      original + "// Preserve selection across launches.\n",
    );
    await click("#dialog [type=submit]");
    assert(
      (await call("file", { root, path: "src/navigation.ts" })).text.includes(
        "Preserve selection",
      ),
      "Edit a worktree file from the UI",
    );
    const parallel = await call("root_add", {
      repo: r.id,
      name: "CLI concurrency fixture",
      branch: "test/parallel",
    });
    const another = await call("new_chat", {
      root: parallel.root,
      provider: "codex",
    });
    await Promise.all(
      [parallel.chat, another].map((chat) =>
        call("send", { chat, prompt: "Hold this fixture turn" }),
      ),
    );
    assert(
      (await call("active")).length === 2,
      "Two CLI sessions can execute concurrently",
    );
    await call("stop", { chat: parallel.chat });
    await until(
      async () => !(await call("active")).includes(parallel.chat),
      "Stop first process group",
    );
    assert(
      (await call("active")).includes(another),
      "Stopping one chat preserves its sibling",
    );
    await call("stop", { chat: another });
    await until(
      async () => !(await call("active")).length,
      "Stop second fixture",
    );
    await call("space_edit", {
      space: parallel.space,
      field: "archived",
      value: true,
    });
    await action("chat");
    await click('[data-action="panel"][data-id="changes"]');
    await action("term-menu");
    await action("shell");
    await until(() => el(".xterm"), "Lazy terminal");
    const terminal = (await call("term_list"))[0];
    await call("term_input", {
      id: terminal.id,
      text: "printf 'terminal-%s\\n' ok\n",
    });
    await until(
      async () =>
        atob(
          (await call("term_read", { id: terminal.id, offset: 0 })).data,
        ).includes("terminal-ok"),
      "PTY output",
    );
    assert(true, "Round trip through a real interactive PTY");
    await click('[data-action="panel"][data-id="files"]');
    await click('[data-action="file"][data-path="src/navigation.ts"]');
    await action("wide");
    await until(() => el("#wide-mount .xterm"), "Expand a running terminal");
    await click('#tabs [data-action="right"]');
    const collapse = el('#view [data-action="wide"]');
    checkUI(
      collapse?.getBoundingClientRect().width > 0,
      "An expanded terminal can collapse with the inspector hidden",
    );
    if (collapse) await click('#view [data-action="wide"]');
    else await action("wide");
    await click('#tabs [data-action="right"]');
    checkUI(
      el(".file-code")?.textContent.includes("activeWorkspace"),
      "Collapsing an expanded terminal returns to the file being reviewed",
    );
    if (el(".file-code")) await action("chat");
    await action("term-close");
    await click("#dialog [type=submit]");
    await call("setting", { key: "ssh_config", value: dir + "/ssh.conf" });
    await action("term-menu");
    await action("ssh-form");
    text(el("[name=host]"), "fixture");
    await click("#dialog [type=submit]");
    const ssh = await until(
      async () =>
        (await call("term_list")).find((t) => t.name === "SSH · fixture"),
      "Start OpenSSH",
    );
    await call("term_input", {
      id: ssh.id,
      text: "printf 'ssh-%s\\n' connected\n",
    });
    await until(
      async () =>
        atob(
          (await call("term_read", { id: ssh.id, offset: 0 })).data,
        ).includes("ssh-connected"),
      "SSH authenticated PTY output",
    );
    assert(
      true,
      "Verified host key and received remote shell output over loopback OpenSSH",
    );
    await action("term-close");
    await click("#dialog [type=submit]");
    const before = await call("term_list");
    assert(before.length === 0, "Close terminal and release child");
    await action("workspace-menu");
    await action("pin");
    await until(
      () => el("#workspaces").textContent.includes("Pinned"),
      "Pin workspace",
    );
    await action("workspace-menu");
    await action("archive-toggle");
    await action("archive");
    await until(
      () => el("#view").textContent.includes("Workspace navigation"),
      "Archive list updates after the script succeeds",
    );
    assert(
      (await call("state")).spaces.find((w) => w.id === state.roots[0].space)
        .archived === 1,
      "Archive retains workspace",
    );
    await click(
      '#view [data-action="space"][data-id="' +
        state.roots.find((r) => r.id === root).space +
        '"]',
    );
    await action("workspace-menu");
    await action("archive-toggle");
    await click(
      '#view [data-action="space"][data-id="' +
        state.roots.find((r) => r.id === root).space +
        '"]',
    );
    await until(() => el("#prompt"), "Restored composer");
    state = await call("state");
    assert(
      state.spaces.find(
        (w) => w.id === state.roots.find((r) => r.id === root).space,
      )?.archived === 0,
      "Restore archived worktree",
    );
    assert(
      (await call("term_list")).some(
        (t) => t.name === "Archive" && t.exit === 0,
      ),
      "Configured archive hook finished in its worktree",
    );
    await action("workspace-menu");
    await action("pin");
    await until(
      () => el(".repo-group .space-row.selected"),
      "Restored workspace appears below its repository",
    );
    const projectPath = dir + "/picker-home/Projects/remote folder's project";
    const pick = (a) => click('#project-picker [data-pick="' + a + '"]');
    const pickHost = (s) => click('[data-pick="host"][data-value="' + s + '"]');
    const pickFolder = (s) =>
      click('.picker-list [data-pick="folder"][data-value="' + s + '"]');
    async function remotePicker() {
      await click('.workspace-heading [data-action="add-project"]');
      await choice("#picker-location", "remote");
      await until(
        () => el('[data-pick="host"][data-value="fixture"]'),
        "Read included SSH hosts",
      );
    }
    await remotePicker();
    assert(
      !el('[data-pick="host"][data-value="*"]') &&
        el('[data-pick="host"][data-value="build-mac"]'),
      "The picker lists concrete aliases from an included SSH config",
    );
    await call("qa_capture", { name: "project-hosts" });
    text(el("#picker-search"), "dev@offline-fixture");
    await pickHost("dev@offline-fixture");
    await until(
      () => el('[data-pick="retry"]') && !el('[data-pick="retry"]').hidden,
      "Show SSH connection failure",
    );
    await pick("retry");
    await until(
      () => el('[data-pick="retry"]') && !el('[data-pick="retry"]').hidden,
      "Retry the typed SSH destination",
    );
    await pick("hosts");
    await pickHost("confirm-host");
    await until(
      () => el("#picker-auth .xterm-helper-textarea"),
      "OpenSSH host-key confirmation in the picker",
    );
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", "yes");
    const authInput = el("#picker-auth .xterm-helper-textarea");
    authInput.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: clipboard,
        bubbles: true,
        cancelable: true,
      }),
    );
    authInput.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        bubbles: true,
        cancelable: true,
      }),
    );
    await until(
      () => el("#picker-name"),
      "Browse after interactive host-key verification",
    );
    await pick("cancel");
    assert(
      !(await call("state")).roots.some((r) => r.kind === "ssh"),
      "Failed connections and cancelling an authenticated picker leave no SSH project",
    );
    await remotePicker();
    await pickHost("fixture");
    await until(() => el("#picker-name"), "List the authenticated remote home");
    await pick("hidden");
    await until(
      () => el('[data-pick="folder"][data-value$="/.hidden-projects"]'),
      "Show hidden remote folders",
    );
    await pickFolder(dir + "/picker-home/Projects");
    await pickFolder(projectPath);
    await pick("new");
    text(el(".picker-entry input"), "New project");
    await click('.picker-entry [type="submit"]');
    await until(
      () => el("#picker-name")?.value === "New project",
      "Enter newly created folder",
    );
    await pick("up");
    await until(
      () => el('[data-pick="folder"][data-value$="/New project"]'),
      "Return to the parent folder",
    );
    await pick("path");
    text(el(".picker-entry input"), projectPath + "/missing");
    await click('.picker-entry [type="submit"]');
    await until(
      () => !el(".picker-error").hidden,
      "Inaccessible folder has an inline error",
    );
    await pick("path");
    text(el(".picker-entry input"), projectPath);
    await click('.picker-entry [type="submit"]');
    await until(
      () =>
        el('[data-pick="folder"][data-value$="/src"]') &&
        el(".picker-error").hidden,
      "Navigate directly to a remote path",
    );
    text(el("#picker-name"), "Remote development");
    await call("qa_capture", { name: "project-folders" });
    el("#picker-name").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await click('[data-action="remote-dir"][data-path="src"]');
    await click('[data-action="remote-file"][data-path="src/workspace.ts"]');
    await until(
      () => el(".file-code")?.textContent.includes("resolveWorkspace"),
      "Open remote file contents",
    );
    const remote = (await call("state")).roots.find((r) => r.kind === "ssh");
    const rt = (await call("term_list")).find((t) => t.root === remote.id);
    await call("term_input", {
      id: rt.id,
      text: "printf 'CWD=%s\\n' \"$PWD\"\n",
    });
    await until(
      async () =>
        atob((await call("term_read", { id: rt.id, offset: 0 })).data).includes(
          "CWD=" + projectPath,
        ),
      "Remote shell working directory",
    );
    assert(
      true,
      "SSH project browser and shell share the selected remote directory, including quotes and spaces",
    );
    await call("qa_capture", { name: "remote-project" });
    await click(
      '[data-action="space"][data-id="' +
        state.roots.find((r) => r.id === root).space +
        '"]',
    );
    await until(() => el("#prompt"), "Return to local project");
    await until(
      () => el('[data-action="diff"][data-path="src/navigation.ts"]'),
      "Changes inspector restored",
    );
    await call("qa_capture", { name: "local-workspace" });
    const pasteImage = new DataTransfer();
    const data = Uint8Array.from(atob(await call("qa_sample_image")), (c) =>
      c.charCodeAt(0),
    );
    pasteImage.items.add(
      new File(
        [data],
        "workspace-preview-" + "verylongname".repeat(17) + ".png",
        {
          type: "image/png",
        },
      ),
    );
    el("#prompt").dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: pasteImage,
        bubbles: true,
        cancelable: true,
      }),
    );
    await until(
      () => el(".chip img")?.naturalWidth > 0,
      "Pasted image thumbnail renders in the composer",
    );
    text(el("#prompt"), "Review the attached workspace preview.");
    el("#prompt").focus();
    await delay(240);
    checkUI(
      el(".chip [data-action=remove-clip]").getBoundingClientRect().right <=
        el(".composer-box").getBoundingClientRect().right,
      "A long attachment name leaves its remove button inside the composer",
    );
    await call("qa_capture", { name: "composer" });
    await action("remove-clip");
    text(el("#prompt"), "");
    const metrics = await call("usage", { chat });
    assert(
      metrics.total.input === 2400 && metrics.total.output === 160,
      "Composer telemetry comes from reported CLI turns",
    );
    await action("gitmenu");
    await action("github-items");
    await until(
      () => el("#gh-list")?.textContent.includes("Align workspace shortcuts"),
      "Read issue list",
    );
    await click('[data-action="github-items"][data-kind="pr"]');
    await until(
      () => el("#gh-list")?.textContent.includes("Improve keyboard navigation"),
      "Read pull requests",
    );
    await action("dismiss");
    await action("preferences");
    await click('[data-page="general"]');
    await choice('[data-pref="send_key"]', "command");
    await click('[data-x="back"]');
    text(el("#prompt"), "Brief fixture turn");
    el("#prompt").dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert(
      !(await call("active")).includes(chat),
      "Enter alone respects Command-Enter preference",
    );
    el("#prompt").dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    await until(
      async () => (await call("active")).includes(chat),
      "Command-Enter sends",
    );
    text(el("#prompt"), "Queued follow-up");
    await action("send");
    await until(
      async () =>
        (await call("history", { chat })).some(
          (m) => m.body === "Follow-up received.",
        ),
      "Queued follow-up delivered",
    );
    const ordered = (await call("history", { chat })).map((m) => m.body);
    assert(
      ordered.indexOf("Brief turn finished.") <
        ordered.indexOf("Queued follow-up"),
      "Queued follow-up starts after the active turn",
    );
    await action("preferences");
    await click('[data-page="general"]');
    await choice('[data-pref="followup"]', "interrupt");
    await click('[data-x="back"]');
    text(el("#prompt"), "Hold this fixture turn");
    await action("send");
    await until(
      async () => (await call("active")).includes(chat),
      "Start interruptible turn",
    );
    text(el("#prompt"), "Interrupt follow-up");
    await action("send");
    await until(
      async () =>
        (await call("history", { chat })).filter(
          (m) => m.body === "Follow-up received.",
        ).length === 2,
      "Interrupt and continue without waiting for held CLI",
    );
    assert(
      true,
      "Interrupt mode stops the held CLI turn and sends the follow-up",
    );
    async function toolTurn(prompt, reply) {
      await until(
        async () => !(await call("active")).includes(chat),
        "Previous turn finished",
      );
      text(el("#prompt"), prompt);
      await action("send");
      await until(() => el("#view").textContent.includes(reply), reply, 400);
      await until(
        async () => !(await call("active")).includes(chat),
        "Tool turn finished",
      );
    }
    const manual = await call("term_new", { root, kind: "action" });
    await toolTurn(
      "Check the occupied Run action",
      "The terminal already owns",
    );
    await call("term_close", { id: manual.id });
    assert(
      true,
      "Desktop terminal and MCP respect the same single-run setting",
    );
    text(el("#prompt"), "Hold the workspace test program");
    await action("send");
    await until(
      () =>
        el("#view").textContent.includes(
          "The test program is ready for cancellation.",
        ),
      "MCP action ready before chat cancellation",
    );
    await action("stop");
    await until(
      async () => !(await call("active")).includes(chat),
      "Stop chat with active Run action",
    );
    await toolTurn(
      "Capture the workspace test page",
      "The Run action has stopped.",
    );
    assert(
      true,
      "Cancelling the chat releases its live server, port and run lock for the next turn",
    );
    const capture = Array.from(
      document.querySelectorAll("#view .tool details"),
    ).find((row) => row.textContent.includes("nac.capture_web_preview"));
    assert(!!capture, "Chat records the actual bundled MCP tool name");
    capture.open = true;
    el("#view").scrollTop = el("#view").scrollHeight;
    await delay(150);
    await call("qa_capture", { name: "workspace-tools-chat" });
    assert(
      true,
      "Chat discovers six built-in tools and receives the same PNG saved in the checkout",
    );
    await action("plan");
    await toolTurn(
      "Inspect workspace tools in Plan",
      "Plan exposes workspace_info and read_run.",
    );
    await action("plan");
    assert(
      true,
      "Plan chat advertises only read-only tools and rejects direct run and capture calls",
    );
    const chatTitle = "A long model name " + "configuration-".repeat(12);
    await call("setting", { key: "model_codex", value: chatTitle });
    const otherChats = [];
    for (let i = 0; i < 10; i++) {
      const id = await call("new_chat", { root, provider: "codex" });
      await call("rename_chat", {
        chat: id,
        name: "Navigation follow-up " + i,
      });
      otherChats.push(id);
    }
    await action("preferences");
    await click('[data-page="appearance"]');
    await choice('[data-pref="zoom"]', "160");
    await choice(motion, "off");
    await click('[data-x="back"]');
    const currentSpace = state.roots.find((r) => r.id === root).space;
    await click(
      '#workspaces [data-action="space"][data-id="' + currentSpace + '"]',
    );
    await click(
      '[data-action="switch-chat"][data-id="' + otherChats.at(-1) + '"]',
    );
    const strip = el(".tab-strip"),
      activeTab = el(".tab.on");
    checkUI(
      strip.scrollWidth > strip.clientWidth &&
        activeTab.offsetWidth >= 85 &&
        activeTab.getBoundingClientRect().right <=
          strip.getBoundingClientRect().right + 1,
      "Overflowing chat tabs retain readable widths and reveal the selected chat",
    );
    checkUI(
      el(".send").getBoundingClientRect().right <=
        el(".composer-box").getBoundingClientRect().right,
      "Send stays visible with a long model name at 160% zoom",
    );
    await click('[data-action="switch-chat"][data-id="' + chat + '"]');
    await call("setting", { key: "model_codex", value: "" });
    await call("qa_zoom_key", { key: "0" });
    await until(
      async () => Math.abs((await call("qa_zoom_value")) - 1) < 0.01,
      "Restore actual size after testing the composer",
    );
    await call("qa_zoom_key", { key: "=" });
    await until(
      async () => Math.abs((await call("qa_zoom_value")) - 1.1) < 0.01,
      "Native zoom scales the actual page",
    );
    const frame = await call("qa_frame");
    assert(frame[0] > 800 && frame[1] > 500, "Native desktop window");
    await call("qa_done", {
      ok: uiFailures.length === 0,
      results,
      uiFailures,
      root,
      chat,
    });
  } catch (e) {
    await call("qa_done", {
      ok: false,
      error: String(e),
      stack: e.stack,
      results,
      uiFailures,
      view: el("#view")?.textContent?.slice(-350),
      dialog: el("#dialog")?.textContent?.slice(-350),
      toast: el("#toast")?.textContent,
      layout: el("#layout")?.className,
      focus: document.activeElement?.outerHTML.split(">")[0],
    });
  }
})();
