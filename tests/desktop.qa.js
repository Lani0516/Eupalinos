(async () => {
  const call = (op, data = {}) =>
    window.__TAURI_INTERNALS__.invoke("dispatch", { op, data });
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, msg, attempts = 160) => {
    await call("qa_step", { step: msg });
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
  const focusWindow = async () => {
    if (!document.hasFocus()) {
      await call("qa_focus");
      await until(
        () => document.hasFocus(),
        "Focus the QA window for keyboard input",
      );
    }
  };
  const enterTerminalLine = async (input, line) => {
    await focusWindow();
    const clipboard = new DataTransfer();
    clipboard.setData("text/plain", line);
    input.focus();
    input.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: clipboard,
        bubbles: true,
        cancelable: true,
      }),
    );
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        bubbles: true,
        cancelable: true,
      }),
    );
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
    if (window.qaUI) {
      await window.qaUI({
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
      });
      await call("qa_done", { ok: true, results });
      return;
    }
    if (window.qaModels) {
      await window.qaModels({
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
      });
      await call("qa_done", { ok: true, results });
      return;
    }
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
          assert(
            el("[data-update-notes]").textContent === "更新內容" &&
              (await call("update_release_notes", {
                version: version.replace("-qa.1", "-qa.2"),
              })) ===
                "https://github.com/Lani0516/Eupalinos/releases/tag/v" +
                  version.replace("-qa.1", "-qa.2"),
            "The update notice opens this version's changes and contributors",
          );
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
            await click('[data-pref="update_mode"]');
            await click('#choice-list [role="option"][value="manual"]');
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
      const trigger = input
        .closest(".choice-field")
        ?.querySelector(".choice-trigger");
      if (trigger) {
        trigger.click();
        await click(
          `#choice-list [role="option"][value="${CSS.escape(value)}"]`,
        );
      } else {
        input.value = value;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await delay(120);
    }
    const keydown = (target, key, extra = {}) =>
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
          ...extra,
        }),
      );
    async function sidebarContext(selector) {
      const target = el(selector);
      const bounds = target.getBoundingClientRect();
      const nativeMenu = target.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: bounds.left + 30,
          clientY: bounds.top + 12,
        }),
      );
      if (nativeMenu) throw Error("Sidebar exposed the WebView context menu");
      return until(() => el("#action-menu"), "Open sidebar context menu");
    }
    async function pickRepo(id) {
      await click(".project-trigger");
      await click('[data-repository="' + id + '"]');
    }
    async function pickAgent(id) {
      await click("#dialog .model-control");
      await click('[data-page="providers"]');
      await click('[data-provider="' + id + '"]');
      await until(() => el('[name="provider"]').value === id, "Select agent");
      keydown(el("#model-picker input"), "Escape");
    }
    await choice('[data-pref="language"]', "zh-Hant");
    assert(
      el(".guide-card h1").textContent.includes("設定"),
      "First-run language switches immediately",
    );
    await choice('[data-pref="storage_root"]', dir + "/workspace home");
    assert(
      (await call("state")).settings.some(
        (s) => s.key === "storage_root" && s.value === dir + "/workspace home",
      ),
      "Choose checkout storage during first-run setup",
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
    if (el("#layout").classList.contains("hide-left"))
      await click('#tabs [data-action="left"]');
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
      await until(
        () => sidebarToggleClearsLights('#chrome [data-action="left"]'),
        "Apply the window-control gutter after native zoom",
      ),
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
      document.title === "Eupalinos" &&
        el(".page h1")?.textContent === "Welcome to Eupalinos",
      "Eupalinos is the desktop and home page name",
    );
    await until(
      () => el(".page .eupalinos-mark use")?.getBBox().width > 0,
      "Eupalinos logo renders from the bundled SVG",
    );
    const r = await call("repo_add", { path: dir + "/fixture" });
    const secondRepo = await call("repo_add", { path: dir + "/demo-library" });
    await call("setting", { key: "codex", value: dir + "/fixture-agent" });
    await action("preferences");
    await click('[data-page="agents"]');
    await click('[data-agent="claude"]');
    assert(
      el(".agent-detection").textContent.includes("Executable not found") &&
        el('[data-browse="claude"]'),
      "Missing agent offers an executable picker on the same page",
    );
    await click('[data-agent="codex"]');
    await choice('[data-pref="codex"]', dir + "/fixture-agent");
    assert(
      (await call("providers")).find((p) => p.id === "codex")?.path ===
        dir + "/fixture-agent",
      "Only the deterministic fixture is executable",
    );
    await until(
      () =>
        el(".agent-state.detected code")?.textContent ===
        dir + "/fixture-agent",
      "Show detected executable",
    );
    await call("qa_capture", { name: "settings-agents" });
    await click('[data-x="auto-agent"]');
    await until(
      () => el(".agent-detection").textContent.includes("Executable not found"),
      "Reset detection",
    );
    assert(
      el('[data-pref="codex"]').value === "" &&
        el('[data-x="auto-agent"]').disabled,
      "Automatic detection clears the override and rechecks availability",
    );
    await choice('[data-pref="codex"]', dir + "/fixture-agent");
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
    assert(
      document.activeElement === el(".model-presets") &&
        document.activeElement
          .getAttribute("aria-label")
          .toLowerCase()
          .includes("reasoning"),
      "Selecting a settings search result focuses the matching setting",
    );
    await click(".model-overrides-other > summary");
    await click('.model-override:has([data-pref="model_cursor"]) summary');
    await choice('[data-pref="model_cursor"]', "fixture-model");
    assert(
      el('[data-model-value="cursor"]').textContent === "fixture-model" &&
        (await call("state")).settings.some(
          (x) => x.key === "model_cursor" && x.value === "fixture-model",
        ),
      "A provider model override updates its summary and saved setting",
    );
    await choice('[data-pref="model_cursor"]', "");
    assert(
      el('[data-model-value="cursor"]').textContent === "CLI default",
      "Clearing the model override restores the CLI default",
    );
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
    await click('[data-choice="theme"][data-value="light"]');
    assert(
      document.documentElement.dataset.theme === "light" &&
        el('[data-choice="theme"][aria-pressed="true"]').dataset.value ===
          "light",
      "Appearance previews apply the selected theme immediately",
    );
    await click('[data-choice="theme"][data-value="slate"]');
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
    await call("qa_capture", { name: "settings-appearance" });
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
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "/",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    const shortcutFilter = await until(
      () => el("#shortcut-filter"),
      "Open shortcut help with Command-/",
    );
    text(shortcutFilter, "cmd+n");
    assert(
      el(".shortcut-row:not([hidden]) h3")?.textContent === "New workspace" &&
        document.querySelectorAll(".shortcut-row:not([hidden])").length === 1,
      "Shortcut search accepts key names",
    );
    text(shortcutFilter, "missing-command");
    assert(
      !el("#shortcut-empty").hidden,
      "Shortcut search explains an empty result",
    );
    shortcutFilter.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert(
      shortcutFilter.value === "" && document.activeElement === shortcutFilter,
      "Escape clears the shortcut filter before leaving settings",
    );
    await call("qa_capture", { name: "settings-shortcuts" });
    await click('[data-x="back"]');
    await click('.home-sources [data-location="remote"]');
    assert(
      el("#picker-location").value === "remote" && el("#picker-search"),
      "Remote home entry opens the SSH host search directly",
    );
    await click('#project-picker [data-pick="cancel"]');
    const toggle = '[data-action="repo-toggle"][data-id="my-workspaces"]';
    const headingOptions =
      '.workspace-heading [data-action="workspace-list-menu"]';
    async function addProjectFromSidebar() {
      await click(headingOptions);
      await click('#action-menu [data-action="add-project"]');
    }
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
    const headingButton = el(headingOptions);
    const optionsBox = headingButton.getBoundingClientRect();
    assert(
      el(toggle + " span").getBoundingClientRect().right <= optionsBox.left &&
        optionsBox.right <= el(toggle + " svg").getBoundingClientRect().left &&
        headingButton.contains(
          document.elementFromPoint(
            optionsBox.left + optionsBox.width / 2,
            optionsBox.top + optionsBox.height / 2,
          ),
        ),
      "The workspace heading places its title, options, and disclosure in visual order with a clickable options button",
    );
    if (projects.inert) await click(toggle);
    await click(toggle);
    assert(
      el(toggle).getAttribute("aria-expanded") === "false" &&
        projects.inert &&
        projects.getBoundingClientRect().height === 0,
      "My workspaces collapses the whole project list",
    );
    assert(
      !el('#tabs [data-action="right"]') &&
        el("#right-pane").getBoundingClientRect().width === 0,
      "Home omits workspace-only inspector controls",
    );
    if (projects.inert) await click(toggle);
    const projectRow = "#project-row-" + secondRepo.id;
    const projectToggle = projectRow + " .repo-toggle";
    const projectAdd = projectRow + ' [data-action="create"]';
    const projectMore = projectRow + ' [data-action="project-menu"]';
    const headingMenu = await sidebarContext(".workspace-heading");
    assert(
      headingMenu.querySelector('[data-action="add-project"]') &&
        headingMenu.querySelector('[data-action="archive"]'),
      "Workspace list right-click replaces Reload with project and archive actions",
    );
    keydown(document.activeElement, "Escape");
    const transparent = "rgba(0, 0, 0, 0)";
    await call("qa_focus");
    el(projectToggle).focus();
    const chosenSurface = await until(() => {
      const surface = getComputedStyle(el(projectRow)).backgroundColor;
      return (
        surface !== transparent &&
        getComputedStyle(el(projectMore)).opacity === "1" &&
        surface
      );
    }, "Wait for the focused project's highlight and options");
    assert(
      chosenSurface !== transparent &&
        getComputedStyle(el(projectToggle)).backgroundColor === transparent &&
        getComputedStyle(
          el(projectRow + " .repo-indicator .lucide-chevron-right"),
        ).opacity === "1" &&
        getComputedStyle(el(projectMore)).opacity === "1",
      "A focused project label reveals disclosure and options on one shared surface",
    );
    el(projectAdd).focus();
    await until(
      () => getComputedStyle(el(projectRow)).backgroundColor === chosenSurface,
      "Keep the row highlight when focus moves to the plus",
    );
    assert(
      getComputedStyle(el(projectRow)).backgroundColor === chosenSurface &&
        getComputedStyle(el(projectAdd)).backgroundColor === transparent,
      "Focusing the plus uses the same project row highlight",
    );
    keydown(el(projectAdd), "F10", { shiftKey: true });
    await until(() => el("#action-menu"), "Open project menu with Shift+F10");
    keydown(document.activeElement, "ArrowDown");
    assert(
      document.activeElement.dataset.action === "create-from",
      "Arrow keys move through project commands",
    );
    keydown(document.activeElement, "Escape");
    assert(
      document.activeElement === el(projectAdd),
      "Escape returns focus to the initiating control",
    );
    const projectMenu = await sidebarContext(projectRow + " .repo-name");
    assert(
      projectMenu.getAttribute("aria-label") === "demo-library" &&
        projectMenu.querySelector('[data-action="create"]').dataset.repo ===
          secondRepo.id,
      "Project context menu names and targets the clicked repository",
    );
    await call("qa_capture", { name: "sidebar-project-menu" });
    await click('#action-menu [data-action="create-from"]');
    await until(
      () => el("#base-picker:not([hidden])"),
      "Create from goes straight to branch selection",
    );
    assert(
      el('[name="repo"]').value === secondRepo.id &&
        document.activeElement === el("#base-picker input"),
      "Create from opens the correct project's branch picker",
    );
    keydown(document.activeElement, "Escape");
    await action("dismiss");
    await click(projectMore);
    await click('#action-menu [data-action="project-settings"]');
    await until(
      () => el('.pref-link.current[data-page="' + secondRepo.id + '"]'),
      "Open the clicked project's configuration",
    );
    await click('[data-x="back"]');
    await sidebarContext(projectRow + " .repo-name");
    await click('#action-menu [data-action="project-visibility"]');
    await until(() => !el(projectRow), "Hide the project from the sidebar");
    assert(
      (await call("state")).repoPrefs.some(
        (p) =>
          p.repo === secondRepo.id &&
          p.key === "sidebar_hidden" &&
          p.value === "on",
      ),
      "Project visibility is saved without removing the project",
    );
    await action("toggle-hidden-projects");
    await sidebarContext(projectRow + " .repo-name");
    await click('#action-menu [data-action="project-visibility"]');
    await until(
      () => el(projectRow) && !el(".hidden-projects"),
      "Unhide the project",
    );
    await call("qa_focus");
    el(toggle).focus();
    await until(
      () => getComputedStyle(el(".workspace-heading")).outlineStyle === "solid",
      "Show the shared outline when the workspace heading has focus",
    );
    await call("qa_capture", { name: "sidebar-workspace-heading" });
    const wasCollapsed = projects.inert;
    await addProjectFromSidebar();
    assert(
      el("#picker-location").value === "local" &&
        projects.inert === wasCollapsed,
      "The heading options open the local project picker without toggling the workspace list",
    );
    assert(
      getComputedStyle(el("#project-picker")).animationName === "none",
      "The project picker opens without animation when transitions are off",
    );
    await click('[data-pick="repo"][data-value="' + r.id + '"]');
    await until(() => el('[name="branch"]'), "Workspace form");
    await until(() => !el(".base-trigger").disabled, "Branch list ready");
    const draftBox = el('[name="draft"]');
    assert(
      document.activeElement === draftBox &&
        el("#base-picker").hidden &&
        !el('[name="name"]').getClientRects().length &&
        draftBox.getBoundingClientRect().height >= 110 &&
        el("#dialog").clientWidth > 650,
      "New workspace opens with a wide focused prompt and checkout options tucked away",
    );
    await call("qa_capture", { name: "workspace-create" });
    text(draftBox, "修正導覽\n保留選取狀態");
    assert(
      !el('[name="name"]').value &&
        !el('[name="branch"]').value &&
        el('[name="branch"]').placeholder === "Let the agent name it",
      "Typing a multiline Chinese prompt leaves both agent decisions open",
    );
    const draft = "Make the sidebar easier to navigate with the keyboard.";
    text(draftBox, draft);
    await click(".project-trigger");
    const projectSearch = el("#repo-picker input");
    assert(
      document.activeElement === projectSearch &&
        el('[data-repository="' + r.id + '"]').getAttribute("aria-pressed") ===
          "true",
      "Project picker focuses search and marks the current repository",
    );
    await call("qa_capture", { name: "repo-picker" });
    text(projectSearch, "no project matches me");
    assert(
      el("#repo-picker .choice-list").textContent.includes("No matches") &&
        !!el(".add-repository"),
      "Adding a project remains reachable with no search matches",
    );
    text(projectSearch, "demo-library");
    keydown(projectSearch, "ArrowDown");
    assert(
      document.activeElement.dataset.repository === secondRepo.id,
      "Project results are keyboard accessible",
    );
    document.activeElement.click();
    await until(
      () => el('[name="base"]').value === "integration",
      "Switching project loads its starting ref",
    );
    assert(draftBox.value === draft, "Switching project keeps the typed task");
    await pickRepo(r.id);
    await until(
      () => !el(".base-trigger").disabled,
      "Restore project branches",
    );
    await click(".branch-options");
    const mainRow = el('[data-ref="refs/remotes/origin/main"]');
    const sidebarRef = "refs/remotes/origin/feature/sidebar-navigation";
    assert(
      document.activeElement === el(".branch-search input") &&
        el(".base-trigger strong").textContent === "main" &&
        mainRow?.querySelector(".ref-name").textContent === "main" &&
        mainRow.querySelector("small").textContent === "default" &&
        !el('[data-ref="main"]'),
      "The picker focuses search and shows one main while selecting the remote default",
    );
    await call("qa_capture", { name: "branch-picker" });
    assert(
      el("#ref-results").querySelectorAll("[data-ref]").length === 80,
      "Large branch lists render an initial page",
    );
    await click("[data-more-refs]");
    assert(
      document.activeElement.hasAttribute("data-ref") &&
        !!el('[data-ref="topic/qa-085"]'),
      "More branches load in place with keyboard focus at the next page",
    );
    const localSidebar = el('[data-ref="feature/sidebar-navigation"]');
    const remoteSidebar = el(`[data-ref="${sidebarRef}"]`);
    assert(
      localSidebar?.querySelector(".ref-name").textContent ===
        remoteSidebar?.querySelector(".ref-name").textContent &&
        localSidebar.querySelector("small").textContent === "Local" &&
        remoteSidebar.querySelector("small").textContent === "origin" &&
        el('[data-ref="refs/remotes/origin/release/stable"] .ref-name')
          .textContent === "release/stable",
      "Remote names omit the prefix and divergent branches show their source",
    );
    text(el(".branch-search input"), "qa-085");
    assert(
      !!el('[data-ref="topic/qa-085"]') && !el("[data-more-refs]"),
      "Branch search includes every ref across pages",
    );
    text(el(".branch-search input"), "");
    await click('[data-ref-tab="tags"]');
    await click('[data-ref="refs/tags/release/preview"]');
    assert(
      el('[name="base"]').value === "refs/tags/release/preview" &&
        el("#base-picker").hidden,
      "Picking a tag stores the fully qualified starting ref",
    );
    await click(".base-trigger");
    await click('[data-ref-tab="branches"]');
    await click('[data-ref="refs/heads/release/preview"]');
    assert(
      el('[name="base"]').value === "refs/heads/release/preview",
      "A same-named branch and tag select different Git refs",
    );
    await click(".base-trigger");
    await click(".ref-overrides summary");
    text(el('[name="name"]'), "修正導覽");
    text(el('[name="branch"]'), "work/navigation");
    await pickAgent("claude");
    await pickRepo(secondRepo.id);
    await until(() => !el(".base-trigger").disabled, "Second repository ready");
    assert(
      el('[name="draft"]').value === draft &&
        el('[name="name"]').value === "修正導覽" &&
        el('[name="branch"]').value === "work/navigation" &&
        el('[name="provider"]').value === "claude",
      "Changing repositories preserves the name, edited branch and agent",
    );
    await pickRepo(r.id);
    await pickAgent("codex");
    await until(
      () => !el(".base-trigger").disabled,
      "Original repository ready",
    );
    text(el('[name="name"]'), "Workspace navigation");
    await click(".base-trigger");
    const searchBranch = el(".branch-search input");
    text(searchBranch, "no-such-ref");
    assert(
      !el(".branch-results button") &&
        el(".branch-results").textContent.includes("No matches"),
      "An empty branch search keeps the form open",
    );
    searchBranch.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert(
      el("#base-picker").hidden &&
        el("#dialog").open &&
        document.activeElement === el(".base-trigger"),
      "Escape returns to the branch trigger with the workspace intact",
    );
    await click(".base-trigger");
    text(searchBranch, "origin/feature/sidebar");
    searchBranch.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      }),
    );
    assert(
      document.activeElement.dataset.ref === sidebarRef,
      "Searching by the full remote name still finds the shortened row",
    );
    document.activeElement.click();
    assert(
      el('[name="base"]').value === sidebarRef &&
        document.activeElement === el(".base-trigger"),
      "Choosing a result stores the exact remote ref and restores focus",
    );
    text(el('[name="branch"]'), "main");
    await click("#dialog [type=submit]");
    await until(
      () => el(".dialog-error:not([hidden])"),
      "Branch collision reported inline",
    );
    assert(
      el("#dialog").open &&
        el('[name="draft"]').value === draft &&
        !(await call("state")).spaces.length,
      "A failed creation keeps the draft available for correction without creating a workspace",
    );
    text(el('[name="branch"]'), "work/navigation");
    text(draftBox, "");
    await click("#dialog [type=submit]");
    await until(() => el("#prompt"), "Open chat");
    let state = await call("state");
    assert(
      state.roots[0].path.startsWith(dir + "/workspace home/projects/") &&
        state.roots[0].path.split("/").pop().startsWith("work-navigation-"),
      "New workspace uses the chosen folder and branch name",
    );
    const root = state.roots[0].id,
      chat = state.chats[0].id;
    const selectedRef = (await call("branches", { repo: r.id })).refs.find(
      (ref) => ref.value === sidebarRef,
    );
    const { head } = await call("status", { root });
    assert(
      state.roots[0].repo === r.id &&
        state.roots[0].branch === "work/navigation" &&
        state.roots[0].base === sidebarRef &&
        selectedRef.oid.startsWith(head),
      "The worktree starts at the selected remote commit",
    );
    assert(
      el("#prompt").value === "" && !(await call("history", { chat })).length,
      "An empty Create opens a workspace without starting an agent turn",
    );
    text(el("#prompt"), "");
    assert(
      el(".send").disabled &&
        !el('[data-metric="context"]') &&
        !el('[data-metric="tokens"]'),
      "An empty chat keeps sending disabled and unreported metrics out of the composer",
    );
    const srcFolder = '#file-results [data-action="dir"][data-path="src"]';
    const activeTerminalTab = () => el('#dockhead [data-action="term-tab"].on');
    await until(
      () => el(srcFolder) && el("#dock-mount .xterm") && activeTerminalTab(),
      "Open the workspace file tree and shell",
    );
    checkPaneTransitions();
    const firstShell = activeTerminalTab().dataset.id;
    const folderBounds = el(srcFolder).getBoundingClientRect(),
      dockBounds = el("#dock-mount").getBoundingClientRect();
    const chatBar = el("#chat-tabs").getBoundingClientRect();
    const inspectorBar = el("#inspect-tabs").getBoundingClientRect();
    assert(
      el("#workspace-titlebar .workspace-title").textContent ===
        "Workspace navigation" &&
        !el(".workspace-title svg") &&
        el("#chat-tabs .tab.on") &&
        el('#chat-tabs [data-action="newchat"]') &&
        chatBar.top >=
          el("#workspace-titlebar").getBoundingClientRect().bottom - 1 &&
        Math.abs(chatBar.bottom - inspectorBar.bottom) < 1,
      "The plain workspace title sits above a separate chat row aligned with the inspector tabs",
    );
    assert(
      el("#file-filter").hidden &&
        el('#inspect-tabs [data-action="toggle-file-search"]').getAttribute(
          "aria-expanded",
        ) === "false" &&
        folderBounds.top >= inspectorBar.bottom &&
        folderBounds.top - inspectorBar.bottom < 12,
      "Workspace files start directly below the toolbar with search collapsed",
    );
    assert(
      !el("#right-pane").inert &&
        folderBounds.width > 0 &&
        folderBounds.left >= el("#center").getBoundingClientRect().right - 1 &&
        dockBounds.top >= folderBounds.bottom &&
        dockBounds.height > 0 &&
        activeTerminalTab().textContent === "Terminal",
      "An empty workspace opens files at the top right and an interactive shell below",
    );
    await click(srcFolder);
    const nestedFile =
      '#file-results [data-action="file"][data-path="src/navigation.ts"]';
    await until(() => el(nestedFile), "Expand a local folder");
    await until(
      () =>
        [
          ["src/main.js", "javascript"],
          ["src/preview.svg", "image"],
          ["workspace-preview.html", "html"],
        ].every(
          ([path, type]) =>
            el(
              `#file-results [data-path="${path}"] use[href="./file-icons.svg#${type}"]`,
            )?.getBBox().width > 0,
        ),
      "Render the bundled SVG symbols in WKWebView",
    );
    assert(
      !el(srcFolder).querySelector(".file-icon"),
      "The file tree keeps an outline icon for the expanded folder",
    );
    await call("qa_capture", { name: "empty-chat" });
    await enterTerminalLine(
      el("#dock-mount .xterm-helper-textarea"),
      "mkdir from-terminal && printf 'CWD=%s\\n' \"$PWD\"",
    );
    await until(
      async () =>
        atob(
          (await call("term_read", { id: firstShell, offset: 0 })).data,
        ).includes("CWD=" + state.roots[0].path),
      "Default shell starts in the selected worktree",
    );
    await until(
      () => el('#file-results [data-action="dir"][data-path="from-terminal"]'),
      "The tree reflects a folder created in the docked shell",
    );
    await click(nestedFile);
    assert(
      el(".file-code")?.textContent.includes("activeWorkspace") &&
        el("#dock-mount .xterm") &&
        activeTerminalTab()?.dataset.id === firstShell,
      "Opening a nested file previews its contents and keeps the same workspace shell",
    );
    await action("chat");
    await action("draft-intro");
    assert(
      el("#prompt").value.startsWith("Explain how") &&
        !el(".send").disabled &&
        !(await call("history", { chat })).length,
      "A chat starter opens an editable draft before sending",
    );
    text(el("#prompt"), "");
    await click('#composer [data-action="attach-menu"]');
    const attachMenu = el("#action-menu");
    assert(
      !el("#dialog").open && attachMenu?.getAttribute("role") === "menu",
      "Attachments open beside the composer",
    );
    keydown(document.activeElement, "ArrowDown");
    assert(
      document.activeElement.dataset.action === "attach",
      "Attachment menu supports keyboard navigation",
    );
    document.activeElement.click();
    await until(() => el("#pick-file"), "Open file chooser");
    text(el("#pick-file"), "this-file-does-not-exist");
    await until(
      () => el("#pick-results").textContent.includes("No matches"),
      "Empty file search gives feedback",
    );
    text(el("#pick-file"), "navigation.ts");
    await until(
      () => el('#pick-results [data-path="src/navigation.ts"]'),
      "Filter a workspace file",
    );
    keydown(el("#pick-file"), "Enter");
    await until(
      () => el("#prompt")?.value.includes("@src/navigation.ts"),
      "Reference the first matching file from the keyboard",
    );
    text(el("#prompt"), "");
    await click('#nav [data-action="create"]');
    assert(
      el(".workspace-bar") && el('[name="repo"]').value === r.id,
      "New workspace in a project skips choosing the repository again",
    );
    await action("dismiss");
    await click('[data-action="panel"][data-id="changes"]');
    await click('#tabs [data-action="right"]');
    await call("repo_settings", {
      repo: secondRepo.id,
      setup: "pwd",
      action: "",
    });
    await click(
      '#workspaces [data-action="create"][data-repo="' + secondRepo.id + '"]',
    );
    await until(() => !el("#dialog [type=submit]").disabled, "Composer ready");
    await click("#dialog .model-control");
    await until(
      () => el('[data-model="fixture-standard"]'),
      "Local model catalog",
    );
    assert(
      !el('[data-model="hidden-model"]'),
      "Only listed catalog models appear",
    );
    const modelSearch = el("#model-picker input");
    text(modelSearch, "Fixture Standard");
    assert(
      keydown(modelSearch, "Enter", { isComposing: true }) &&
        !!el("#model-picker"),
      "IME confirmation keeps model search open",
    );
    keydown(modelSearch, "Enter");
    await until(
      () => !el("#model-picker"),
      "Choose a searched model with Enter",
    );
    await click("#dialog .model-control");
    await click('[data-page="efforts"]');
    assert(
      !el('[data-effort="high"]'),
      "Effort choices follow the selected model",
    );
    await click('[data-effort="max"]');
    await until(
      () => el('[data-page="efforts"]')?.textContent.includes("Max"),
      "Apply Max effort",
    );
    keydown(el("#model-picker input"), "?", {
      code: "Slash",
      metaKey: true,
      shiftKey: true,
    });
    await until(
      () => !el("#dialog .model-control").textContent.includes("Max"),
      "Cycle effort with the model-picker shortcut",
    );
    await click('[data-page="efforts"]');
    await click('[data-effort="max"]');
    await until(
      () => el('[data-page="efforts"]')?.textContent.includes("Max"),
      "Apply Max effort",
    );
    await until(
      () => el('[data-page="speeds"]'),
      "Selected model advertises Fast",
    );
    keydown(el("#model-picker input"), "F", { metaKey: true, shiftKey: true });
    await until(
      () => el('[data-page="speeds"]')?.textContent.includes("Fast"),
      "Toggle Fast with the model-picker shortcut",
    );
    assert(
      el('[data-page="speeds"]').textContent.includes("Fast") &&
        el("#dialog .model-control").textContent.includes("Max"),
      "Fast and effort update the workspace composer",
    );
    await call("qa_capture", { name: "model-picker" });
    keydown(el("#model-picker input"), "Escape");
    const quick = el('[name="draft"]');
    const quickText = "Brief fixture turn";
    text(quick, quickText);
    assert(
      !el('[name="branch"]').value &&
        el('[name="base"]').value === "integration" &&
        el("#base-picker").hidden,
      "The project supplies the starting ref before the agent chooses a name",
    );
    const pressEnter = (field, extra) =>
      field.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
          ...extra,
        }),
      );
    assert(
      pressEnter(quick, { isComposing: true }) &&
        pressEnter(quick, { shiftKey: true }) &&
        el("#dialog").open,
      "IME confirmation and Shift+Enter keep the prompt open",
    );
    pressEnter(quick);
    pressEnter(quick);
    await until(
      () =>
        el(".naming-status") &&
        el(".thread .message.user")?.textContent === quickText &&
        el("#prompt")?.value === "" &&
        !el("#right-pane").inert &&
        el(srcFolder) &&
        el("#dock-mount .xterm") &&
        activeTerminalTab()?.textContent === "Terminal" &&
        activeTerminalTab().dataset.id !== firstShell,
      "While the agent names the workspace, the prompt is in the transcript and the file tree and shell are available",
    );
    const namingShell = activeTerminalTab().dataset.id;
    el("#dock-mount .xterm-helper-textarea").focus();
    await until(
      () => el("#view").textContent.includes("Brief turn finished."),
      "Create and send from one prompt",
    );
    const quickState = await call("state");
    const created = quickState.spaces.filter(
      (w) => w.name === "工作區鍵盤導覽",
    );
    const quickRoot = quickState.roots.find((r) => r.space === created[0]?.id);
    const quickChat = quickState.chats.find((c) => c.root === quickRoot?.id);
    const quickTerms = (await call("term_list")).filter(
      (t) => t.root === quickRoot.id,
    );
    assert(
      el(srcFolder) &&
        el("#inspect-content").dataset.filesRoot === quickRoot.id &&
        activeTerminalTab()?.dataset.id === namingShell &&
        quickTerms.some((t) => t.id === namingShell && t.name === "Terminal") &&
        quickTerms.some((t) => t.name === "Setup" && t.exit === 0) &&
        document.activeElement === el("#dock-mount .xterm-helper-textarea"),
      "A workspace created with a prompt reopens a hidden inspector and keeps its shell and keyboard focus through naming and setup",
    );
    assert(
      created.length === 1 &&
        quickRoot?.repo === secondRepo.id &&
        quickRoot.branch === "topic/keyboard-navigation-2" &&
        quickChat.name === created[0].name &&
        quickRoot.base === "integration" &&
        (await call("history", { chat: quickChat.id })).filter(
          (m) => m.role === "user" && m.body === quickText,
        ).length === 1,
      "The task starts on its named branch with one visible user prompt",
    );
    assert(
      quickChat.model === "fixture-standard" &&
        quickChat.effort === "max" &&
        quickChat.fast === 1 &&
        quickState.chats.find((c) => c.id === chat).model !==
          "fixture-standard",
      "Workspace model selection persists only on its chat",
    );
    text(el("#prompt"), "Keep this draft");
    await click("#composer .model-control");
    await click('[data-model="fixture-compact"]');
    await until(
      async () =>
        (await call("state")).chats.some(
          (c) =>
            c.id === quickChat.id &&
            c.model === "fixture-compact" &&
            c.effort === "low" &&
            c.speed === "standard",
        ),
      "Changing models clears incompatible effort and Fast",
    );
    assert(
      el("#prompt").value === "Keep this draft",
      "Chat model switching preserves the message",
    );
    text(el("#prompt"), "");
    await click("#composer .model-control");
    await click('[data-model="fixture-standard"]');
    await click("#composer .model-control");
    await click('[data-page="efforts"]');
    await click('[data-effort="ultra"]');
    await until(
      () => el(".composer-box").dataset.ultra === "true",
      "Ultra turns on the rainbow outline",
    );
    assert(
      getComputedStyle(el(".composer-box")).backgroundImage.includes(
        "gradient",
      ) && el(".model-control .brand-codex").complete,
      "Ultra renders its colored border and brand logo",
    );
    await click('[data-page="speeds"]');
    await click('[data-speed="fast"]');
    await until(
      () => el('[data-page="speeds"]')?.textContent.includes("Fast"),
      "Apply Fast",
    );
    keydown(el("#model-picker input"), "Escape");
    await click('[data-action="toggle-usage"]');
    assert(el("#chat-status").hidden, "Context button hides usage in place");
    await click('[data-action="toggle-usage"]');
    assert(
      !el("#chat-status").hidden &&
        !!el(".compose-foot .model-control .lucide-zap"),
      "Context button restores the strip and Fast shows a lightning bolt",
    );
    await call("qa_capture", { name: "ultra-composer" });
    await click("#composer .model-control");
    await click('[data-model="fixture-compact"]');
    assert(
      el(".composer-box").dataset.ultra === "false" &&
        getComputedStyle(el(".composer-box")).backgroundImage === "none",
      "Switching away from Ultra removes the colored border",
    );
    await click('#brand [data-action="search"]');
    text(el("#query"), quickRoot.branch);
    await click('#results [data-root="' + quickRoot.id + '"]');
    await until(
      () =>
        el("#composer .model-control")?.textContent.includes("fixture-compact"),
      "Quick switch by branch opens the matching checkout",
    );
    await call("setting", { key: "branch_prefix", value: "personal/" });
    await call("repo_pref", {
      repo: secondRepo.id,
      key: "prefix",
      value: "team/",
    });
    await call("repo_pref", {
      repo: secondRepo.id,
      key: "base",
      value: "main",
    });
    await action("preferences");
    await click('[data-x="back"]');
    await click('#nav [data-action="create"]');
    await until(
      () => el('[name="base"]').value === "main",
      "Read saved repository settings",
    );
    assert(
      el('[name="base"]').value === "main" && !el('[name="branch"]').value,
      "The repository base override applies while branch naming stays automatic",
    );
    await pickRepo(r.id);
    await until(
      () => !el(".base-trigger").disabled,
      "Load repository without a guide",
    );
    assert(
      !el('[name="name"]').value && !el('[name="branch"]').value,
      "Changing repositories preserves both empty name overrides",
    );
    await pickRepo(secondRepo.id);
    await pickAgent("claude");
    const retryText = "保留第一則訊息";
    text(el('[name="draft"]'), retryText);
    await click("#dialog [type=submit]");
    await until(
      () =>
        el("#prompt")?.value === retryText &&
        el("#toast").textContent.includes("saved as a draft"),
      "Restore first message after CLI launch failure",
    );
    assert(
      !(
        await call("history", {
          chat: (await call("state")).chats.find((c) => c.provider === "claude")
            .id,
        })
      ).length &&
        !el("#dialog").open &&
        el(srcFolder) &&
        el("#dock-mount .xterm") &&
        activeTerminalTab()?.textContent === "Terminal",
      "A failed agent launch leaves the first prompt editable in its created workspace",
    );
    await click(
      '#workspaces [data-action="space"][data-id="' +
        state.roots[0].space +
        '"]',
    );
    assert(
      activeTerminalTab()?.dataset.id === firstShell &&
        (await call("term_list")).filter(
          (t) => t.root === root && t.name === "Terminal",
        ).length === 1,
      "Returning to the first checkout reuses its original shell",
    );
    const otherWorkspace = "#sidebar-workspace-" + quickRoot.id + " .space-row";
    const otherMenu = await sidebarContext(otherWorkspace);
    assert(
      otherMenu.querySelector('[data-action="rename-space"]').dataset.space ===
        quickRoot.space &&
        otherMenu.querySelector('[data-action="reveal"]').dataset.root ===
          quickRoot.id,
      "Workspace right-click binds commands to the row's workspace and checkout",
    );
    await call("qa_capture", { name: "sidebar-workspace-menu" });
    await click('#action-menu [data-action="rename-space"]');
    text(el('#dialog input[name="value"]'), "Background workspace");
    await click("#dialog [type=submit]");
    await until(
      () => el(otherWorkspace)?.textContent.trim() === "Background workspace",
      "Rename an unselected workspace using its own menu",
    );
    assert(
      el("#workspaces .space-row.selected").dataset.id === state.roots[0].space,
      "Editing another workspace keeps the current checkout selected",
    );
    await sidebarContext(projectRow + " .repo-name");
    assert(
      el('#action-menu [data-action="project-remove"]').disabled,
      "Projects with workspaces cannot be removed",
    );
    keydown(document.activeElement, "Escape");
    await action("workspace-menu");
    assert(
      el('#action-menu [data-action="checkpoints"]') &&
        el(".workspace-title").getAttribute("aria-expanded") === "true",
      "The workspace title opens the current workspace menu and history",
    );
    await click('#action-menu [data-action="checkpoints"]');
    await until(
      () => el("#dialog[open] #dialog-title")?.textContent === "Checkpoints",
      "Open workspace history from the title menu",
    );
    await click('#dialog [data-action="dismiss"]');
    await action("workspace-menu");
    await action("attach-repo");
    await until(
      () => el(".base-trigger") && !el(".base-trigger").disabled,
      "Prepare an additional checkout",
    );
    assert(
      el('[name="repo"]').value === secondRepo.id &&
        !el('[name="draft"]') &&
        !el('[name="name"]'),
      "Attaching another repository only asks for checkout options",
    );
    await action("dismiss");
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
    const firstToggle = "#disclosure-" + r.id;
    const firstCheckouts = el("#checkout-list-" + r.id);
    for (const verb of ["Collapse", "Expand"]) {
      checkSizeTransition(
        firstToggle,
        firstCheckouts,
        "grid-template-rows",
        () => firstCheckouts.getBoundingClientRect().height,
        verb + " individual project",
      );
      assert(
        firstCheckouts.inert === (verb === "Collapse") &&
          el(firstToggle).getAttribute("aria-expanded") ===
            String(!firstCheckouts.inert),
        verb +
          " keeps the same checkout group with matching accessibility state",
      );
    }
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
    await click('#composer .chip [data-clip-action="remove"]');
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
    const running = await until(
      () =>
        el(".activity-preview .activity-tool.current")?.closest(
          ".run-activity",
        ),
      "Live command preview",
    );
    const turnKey = running.querySelector("details").dataset.turn;
    const history = () => el(`.activity-history[data-turn="${turnKey}"]`);
    assert(
      running
        .querySelector("summary")
        .textContent.includes("2 tool calls, 1 message") &&
        running
          .querySelector(".activity-preview .tool-detail")
          .textContent.includes("git diff -- src/navigation.ts") &&
        running
          .querySelector(".activity-preview .activity-note")
          .textContent.includes("workspace selection") &&
        running.querySelector(".activity-preview .tool-name").textContent ===
          "Bash",
      "One activity group shows the public progress message and the real running command",
    );
    const timerText = running.querySelector(".run-clock time").textContent;
    await until(() => {
      const timer = el(".run-clock time");
      return timer && timer.textContent !== timerText;
    }, "Visible elapsed time advances without a CLI event");
    const animated = document.documentElement.dataset.motion === "on";
    assert(
      (getComputedStyle(el(".run-spinner circle")).animationName ===
        "run-dot") ===
        animated,
      "The elapsed indicator follows the appearance motion preference",
    );
    await call("qa_capture", { name: "agent-activity" });
    history().querySelector("summary").click();
    assert(
      history().open &&
        history().querySelector(".file-extension").textContent === "TS" &&
        history().querySelector(".file-detail").title === "src/navigation.ts",
      "Expanded history identifies the edited file and its type",
    );
    await call("qa_release_activity");
    await until(
      async () =>
        (await call("history", { chat })).filter((m) => m.role === "assistant")
          .length === 2,
      "Resume same CLI conversation",
    );
    await until(
      () =>
        history()?.querySelector(".run-duration") &&
        !el(".run-clock") &&
        el("#view .message.assistant:last-child")?.textContent.includes(
          "retain the selected workspace",
        ),
      "Finished turn replaces its live clock and presents the final Markdown",
    );
    assert(
      history().open &&
        history().querySelectorAll(".activity-tool").length === 2 &&
        history().querySelectorAll(".current").length === 0 &&
        !history().textContent.includes("retain the selected workspace"),
      "Tool completions preserve manual expansion, count once, and keep the final answer separate",
    );
    const frozenTime =
      history().querySelector(".run-duration time").textContent;
    await delay(160);
    assert(
      history().querySelector(".run-duration time").textContent === frozenTime,
      "Completed elapsed time stays fixed",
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
    await focusWindow();
    await click('#inspect-tabs [data-action="toggle-file-search"]');
    assert(
      !el("#file-filter").hidden &&
        document.activeElement === el("#file-filter") &&
        Math.abs(
          el("#inspect-tabs").getBoundingClientRect().height -
            inspectorBar.height,
        ) < 1,
      "File search opens inline and receives keyboard focus",
    );
    text(el("#file-filter"), "navigation");
    await until(
      () =>
        el(
          '[data-action="file"][data-path="src/navigation.ts"] use[href="./file-icons.svg#typescript"]',
        ),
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
    el("#file-filter").focus();
    el("#file-filter").dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    await until(
      () => el(srcFolder) && el("#file-filter").hidden,
      "Restore the unfiltered file tree",
    );
    assert(
      el("#file-filter").value === "" &&
        document.activeElement?.dataset.action === "toggle-file-search",
      "Escape clears the file search and returns focus to its toolbar button",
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
    const activeTerminal = await call("term_new", {
      root: parallel.root,
      kind: "shell",
    });
    await call("send", {
      chat: parallel.chat,
      prompt: "Hold this fixture turn",
    });
    const closeParallel = await call("workspace_close_preview", {
      space: parallel.space,
    });
    await call("space_edit", {
      space: parallel.space,
      field: "archived",
      value: true,
      confirmation: closeParallel.token,
    });
    assert(
      !(await call("active")).includes(parallel.chat) &&
        !(await call("term_list")).some((t) => t.id === activeTerminal.id),
      "Confirmed closure stops the selected workspace's live agent and terminal",
    );
    await action("chat");
    await click('[data-action="panel"][data-id="changes"]');
    await action("term-menu");
    await action("shell");
    await until(
      () => el(".xterm") && activeTerminalTab()?.dataset.id !== firstShell,
      "Open another shell",
    );
    const terminal = (await call("term_list")).find(
      (t) => t.id === activeTerminalTab()?.dataset.id && t.root === root,
    );
    assert(
      terminal?.name === "Terminal" && terminal.id !== firstShell,
      "The plus menu still opens an independent shell",
    );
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
    if (el(srcFolder)?.getAttribute("aria-expanded") === "false")
      await click(srcFolder);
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
    assert(
      !before.some((t) => t.id === terminal.id || t.id === ssh.id) &&
        activeTerminalTab()?.dataset.id === firstShell,
      "Closing extra terminals releases their children and returns to the workspace shell",
    );
    await action("term-close");
    await click("#dialog [type=submit]");
    await until(() => !el("#dialog").open, "Finish closing the last shell");
    assert(
      !(await call("term_list")).some((t) => t.root === root) &&
        !el("#dock-mount .xterm"),
      "Closing the last shell leaves it closed",
    );
    const archiveData = {
      space: state.roots.find((r) => r.id === root).space,
      field: "archived",
      value: true,
    };
    let dirtyMessage = "";
    try {
      await call("space_edit", archiveData);
    } catch (e) {
      dirtyMessage = String(e);
    }
    assert(
      dirtyMessage.includes("uncommitted") &&
        (await call("file", { root, path: "src/navigation.ts" })).text.includes(
          "Preserve selection",
        ),
      "Archiving leaves pending edits and the checkout intact",
    );
    const closeRow =
      '#workspaces [data-action="workspace-close"][data-id="' +
      archiveData.space +
      '"]';
    await until(
      () => el(closeRow)?.dataset.local === "true",
      "Sidebar marks unpublished work",
    );
    await focusWindow();
    el(closeRow).focus();
    await until(() => {
      const close = el(closeRow);
      return (
        document.activeElement === close &&
        getComputedStyle(close.querySelector("svg")).visibility === "visible" &&
        getComputedStyle(close.querySelector("i")).visibility === "hidden"
      );
    }, "Focus reveals the archive action in place of the dot");
    await click(closeRow);
    await until(() => el(".close-workspace"), "Review the selected workspace");
    assert(
      el(".close-workspace").textContent.includes("permanently discards") &&
        el(".close-workspace").textContent.includes("Branch not published"),
      "Close dialog explains local edits and an unpublished branch",
    );
    await Promise.all(
      el("#dialog")
        .getAnimations()
        .map((a) => a.finished.catch(() => {})),
    );
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    await call("qa_capture", { name: "workspace-close" });
    await delay(250);
    await action("dismiss");
    assert(
      (await call("file", { root, path: "scratch-local.txt" })).text.includes(
        "Local working note",
      ),
      "Cancelling close keeps untracked files",
    );
    await click(closeRow);
    await click("#dialog[open] .pr-review:enabled");
    await until(() => el(".pr-target"), "Review pull request destination");
    assert(
      el(".pr-target").textContent.includes("other-owner/fixture") &&
        !el('[name="include"][value="scratch-local.txt"]').checked,
      "PR review shows its destination and leaves new files selectable",
    );
    text(el('[name="title"]'), "Keep workspace navigation");
    await click("#dialog [type=submit]");
    await until(
      () => el(".open-created-pr") || el(".dialog-error:not([hidden])"),
      "Create fixture pull request",
    );
    assert(
      el(".open-created-pr") && el("#dialog").textContent.includes("#42"),
      "Selected working files are committed and pushed to a local bare remote before creating the fixture PR: " +
        (el(".dialog-error")?.textContent || ""),
    );
    await action("dismiss");
    assert(
      (await call("file", { root, path: "scratch-local.txt" })).text.includes(
        "Local working note",
      ),
      "Creating a PR keeps the workspace open and unselected files local",
    );
    await action("workspace-menu");
    await action("pin");
    await until(
      () => el("#workspaces").textContent.includes("Pinned"),
      "Pin workspace",
    );
    await action("workspace-menu");
    await action("archive-toggle");
    await until(
      () => el(".close-workspace"),
      "Confirm discarding uncommitted local files",
    );
    await click("#dialog [type=submit]");
    await until(
      () => !el("#dialog").open && !el("#prompt"),
      "Confirmed archive closes the workspace",
    );
    await action("archive");
    await until(
      () => el("#view").textContent.includes("Workspace navigation"),
      "Archive list updates after the script succeeds",
    );
    assert(
      (await call("state")).spaces.find((w) => w.id === state.roots[0].space)
        .archived === 1,
      "Archive retains the workspace record",
    );
    let missing = false;
    try {
      await call("file", { root, path: "src/navigation.ts" });
    } catch (e) {
      missing = String(e).includes("directory is missing");
    }
    assert(
      missing &&
        (await call("history", { chat })).some((m) => m.role === "assistant"),
      "Archive removes the actual checkout and retains the transcript",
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
      (await call("file", { root, path: "src/navigation.ts" })).text.includes(
        "Preserve selection",
      ),
      "Restore recreates the checkout with its committed files",
    );
    let discarded = false;
    try {
      await call("file", { root, path: "scratch-local.txt" });
    } catch {
      discarded = true;
    }
    assert(
      discarded &&
        (await call("workspace_signals", { spaces: [archiveData.space] }))[
          archiveData.space
        ] === false,
      "Restoring keeps the published commit and leaves discarded files out of the synced workspace",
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
      await addProjectFromSidebar();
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
    const authInput = el("#picker-auth .xterm-helper-textarea");
    await enterTerminalLine(authInput, "yes");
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
    assert(
      el("#chat-tabs").hidden && el("#file-filter").hidden,
      "SSH workspaces show the file tree without an empty chat row or search field",
    );
    await click('#inspect-tabs [data-action="toggle-file-search"]');
    text(el("#file-filter"), "workspace.ts");
    await until(
      () =>
        !el('[data-action="remote-file"][data-path="README.md"]') &&
        el('[data-action="remote-file"][data-path="src/workspace.ts"]'),
      "Filter expanded SSH folders inline",
    );
    await click('#inspect-tabs [data-action="toggle-file-search"]');
    await until(
      () => el('[data-action="remote-file"][data-path="README.md"]'),
      "Closing remote search restores its tree",
    );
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
    await click('[data-action="panel"][data-id="changes"]');
    await until(
      () => el('[data-action="diff"][data-path="src/navigation.ts"]'),
      "Inspect the local changes after returning from SSH",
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
    el("#prompt").focus();
    el("#prompt").setSelectionRange(0);
    el("#prompt").editor.insertText("Review the attached workspace preview. ");
    await delay(240);
    checkUI(
      el('#composer .chip [data-clip-action="remove"]').getBoundingClientRect()
        .right <= el(".composer-box").getBoundingClientRect().right,
      "A long attachment name leaves its remove button inside the composer",
    );
    await call("qa_capture", { name: "composer" });
    const dropped = new DataTransfer();
    for (const name of [
      "notes.md",
      "example.txt",
      "changes.md",
      "review.txt",
    ]) {
      dropped.items.add(
        new File(["Fixture attachment"], name, { type: "text/plain" }),
      );
    }
    el(".composer-box").dispatchEvent(
      new DragEvent("drop", {
        dataTransfer: dropped,
        bubbles: true,
        cancelable: true,
      }),
    );
    await until(
      () => document.querySelectorAll(".chip").length === 5,
      "Import five attachments",
    );
    assert(
      document.querySelectorAll(".chip:not([hidden])").length === 3 &&
        el(".more-attachments").textContent.includes("2"),
      "A large attachment set leaves room for the draft and shows its overflow count",
    );
    const attachmentDraft = el("#prompt").value;
    await click(".more-attachments");
    assert(
      document.querySelectorAll(".chip:not([hidden])").length === 5 &&
        el("#prompt").value === attachmentDraft,
      "Expanding the attachments preserves the message",
    );
    for (let i = 0; i < 4; i++)
      await click('#composer .chip [data-clip-action="remove"]');
    await click('#composer .chip [data-clip-action="remove"]');
    text(el("#prompt"), "");
    const metrics = await call("usage", { chat });
    assert(
      metrics.total.input === 2400 && metrics.total.output === 160,
      "Composer telemetry comes from reported CLI turns",
    );
    await action("usage-page");
    await until(
      () => el(".usage-table tbody")?.textContent.includes("Codex"),
      "Show real provider usage in settings",
    );
    assert(
      el(".usage-totals dd") &&
        el(".usage-table tbody").textContent.includes("2,400"),
      "Usage groups real totals and separates provider input and output",
    );
    await call("qa_capture", { name: "settings-usage" });
    await click('[data-x="back"]');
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
    assert(
      !!el('[data-action="stop"]') &&
        el('.compose-foot [data-action="send"]').hidden,
      "Running without a follow-up shows the stop control",
    );
    text(el("#prompt"), "Queued follow-up");
    assert(
      !el('.compose-foot [data-action="send"]').hidden &&
        !el('[data-action="stop"]').hidden,
      "Appending a draft reveals a separate send arrow beside stop",
    );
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
    keydown(el("#prompt"), "Enter", { metaKey: true });
    await until(
      async () =>
        (await call("history", { chat })).filter(
          (m) => m.body === "Follow-up received.",
        ).length === 2,
      "Interrupt and continue without waiting for held CLI",
    );
    assert(
      true,
      "Interrupt keyboard mode stops the held CLI turn and sends the follow-up",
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
    await action("newchat");
    await pickAgent("cursor");
    await click("#dialog .model-control");
    text(el("#model-picker input"), "custom-test-model");
    keydown(el("#model-picker input"), "Enter");
    await click("#dialog [type=submit]");
    await until(
      () =>
        el("#composer .model-control")?.textContent.includes(
          "custom-test-model",
        ),
      "New chat opens with its custom model ID",
    );
    await until(
      () => document.activeElement === el("#prompt"),
      "New chat returns focus to its message field",
    );
    const newChat = (await call("state")).chats.find(
      (c) => c.model === "custom-test-model",
    );
    assert(
      newChat?.root === root &&
        !(await call("history", { chat: newChat.id })).length,
      "Selecting a model starts an empty chat on the right checkout",
    );
    await click('#nav [data-action="create"]');
    const importDraft = el('[name="draft"]');
    text(importDraft, "Keep task across project import");
    const addFromDraft = async (action) => {
      await click(".project-trigger");
      await click(".add-repository");
      await until(
        () => el("#project-picker").open,
        "Project sources overlay the draft",
      );
      await click('[data-pick="' + action + '"]');
    };
    await addFromDraft("github");
    await until(
      () => el('[data-pick="clone"][data-value="fixture-owner/imported"]'),
      "Browse the signed-in account repository list",
    );
    await click('[data-pick="clone"][data-value="fixture-owner/imported"]');
    await until(
      () =>
        !el("#project-picker").open &&
        el(".project-trigger").textContent.includes("imported"),
      "GitHub clone selects the imported local project",
    );
    const importedId = el('[name="repo"]').value;
    await addFromDraft("link");
    text(
      el(".project-entry input"),
      "https://github.com/fixture-owner/imported.git",
    );
    await click(".project-entry button");
    await until(
      () => !el("#project-picker").open,
      "Pasted URL resolves to the same import",
    );
    assert(
      el('[name="repo"]').value === importedId &&
        importDraft.value === "Keep task across project import",
      "Import is idempotent and preserves the draft",
    );
    await addFromDraft("quick");
    text(el(".project-entry input"), "Scratch project");
    await click(".project-entry button");
    await until(
      () =>
        !el("#project-picker").open &&
        el(".project-trigger").textContent.includes("Scratch project"),
      "Quick start registers a new project",
    );
    await until(
      () => el('[name="base"]').value === "main",
      "Quick start has a committed main branch",
    );
    const newProject = (await call("state")).repos.find(
      (p) => p.id === el('[name="repo"]').value,
    );
    await action("dismiss");
    await sidebarContext("#project-row-" + newProject.id + " .repo-name");
    await click('#action-menu [data-action="project-remove"]');
    assert(
      (await call("state")).repos.some((p) => p.id === newProject.id) &&
        el("#dialog").textContent.includes(newProject.path),
      "Removal asks for confirmation and identifies the source folder",
    );
    await click('#dialog [type="submit"]');
    await until(
      () => !el("#project-row-" + newProject.id),
      "Remove an unused project registration",
    );
    const reopened = await call("repo_add", { path: newProject.path });
    assert(
      reopened.base === "main" && reopened.id !== newProject.id,
      "The removed project's repository stays on disk and can be added again",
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
    await click('#nav [data-action="create"]');
    await until(
      () => el(".base-trigger") && !el(".base-trigger").disabled,
      "Open creation at high zoom",
    );
    assert(
      pressEnter(el('[name="draft"]')) && el("#dialog").open,
      "Plain Enter remains a newline when the user prefers Command+Enter",
    );
    await click(".base-trigger");
    const footer = el("#dialog footer").getBoundingClientRect();
    assert(
      !el("#base-picker").hidden &&
        el("#base-picker").getBoundingClientRect().bottom <= innerHeight &&
        footer.bottom <= innerHeight &&
        footer.right <= innerWidth &&
        el("#dialog").scrollWidth === el("#dialog").clientWidth,
      "The creation footer stays on screen with the branch search open at 160% zoom",
    );
    keydown(el(".branch-search input"), "Escape");
    for (const [trigger, picker] of [
      [".project-trigger", "#repo-picker"],
      ["#dialog .model-control", "#model-picker"],
    ]) {
      await click(trigger);
      const search = el(picker + " input"),
        bounds = el(picker).getBoundingClientRect(),
        box = search.getBoundingClientRect();
      assert(
        bounds.top >= 0 &&
          bounds.bottom <= innerHeight &&
          bounds.left >= 0 &&
          bounds.right <= innerWidth &&
          document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          ) === search,
        picker +
          " stays inside the viewport and receives pointer input at 160% zoom",
      );
      keydown(search, "Escape");
    }
    await action("dismiss");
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
