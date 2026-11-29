import { $, esc, icon, call, providers, toast } from "./common.js";
import { checkUpdates, updateStatus } from "./updates.js";
import { L, t } from "./locale.js";
import { animatePaneIn } from "./motion.js";
import {
  identity,
  machineName,
  portrait,
  repoPortrait,
  refreshIdentity,
  observeIdentity,
} from "./identity.js";

const pages = [
  [
    "Personal",
    [
      ["general", "General", "SlidersHorizontal"],
      ["account", "Account", "UserCircle"],
      ["usage", "Usage", "BarChart3"],
      ["appearance", "Appearance", "Palette"],
      ["shortcuts", "Keyboard shortcuts", "Keyboard"],
      ["models", "Default models", "Cpu"],
      ["artifacts", "Artifacts", "Shapes"],
      ["git", "Git", "GitBranch"],
    ],
  ],
  [
    "Agents & environment",
    [
      ["agents", "Agents", "Bot"],
      ["environment", "Environment", "KeyRound"],
    ],
  ],
];
const shortcutRows = [
  ["New workspace", "⌘ N"],
  ["New chat", "⌘ T"],
  ["Search", "⌘ K"],
  ["Settings", "⌘ ,"],
  ["Search settings", "⌘ F"],
  ["Zoom in", "⌘ +"],
  ["Zoom out", "⌘ −"],
  ["Actual size", "⌘ 0"],
  ["Toggle sidebar", "⌘ B"],
  ["Toggle inspector", "⌥ ⌘ B"],
  ["Run action", "⌘ R"],
  ["Edit file", "⌘ E"],
];
const attr = esc;
function rememberFocus(container) {
  const focused = document.activeElement;
  const key = container.contains(focused)
    ? [
        "id",
        "data-pref",
        "data-toggle",
        "data-value",
        "data-repotab",
        "data-page",
        "data-x",
      ].find((name) => focused.hasAttribute(name))
    : null;
  if (!key) return () => {};
  const selector = `[${key}="${CSS.escape(focused.getAttribute(key))}"]`;
  const { selectionStart, selectionEnd, selectionDirection } = focused;
  return () => {
    const replacement = container.querySelector(selector);
    replacement?.focus({ preventScroll: true });
    if (selectionStart != null && replacement?.selectionStart != null)
      replacement.setSelectionRange(
        selectionStart,
        selectionEnd,
        selectionDirection,
      );
  };
}
const command = (id, label, glyph = "", extra = "") =>
  `<button type="button" class="pref-button" data-x="${id}" ${extra}>${glyph ? icon(glyph, 15) : ""}${esc(label)}</button>`;
function line(title, desc, control, hint = "") {
  return `<div class="pref-row"><div class="pref-copy"><h3>${esc(title)}</h3>${desc ? `<p>${esc(desc)}</p>` : ""}${hint ? `<small>${esc(hint)}</small>` : ""}</div><div class="pref-control">${control}</div></div>`;
}
const opts = (pairs, value) =>
  pairs
    .map(
      ([key, label]) =>
        `<option value="${attr(key)}" ${String(value) === key ? "selected" : ""}>${esc(label)}</option>`,
    )
    .join("");
const toggle = (key, value, label) =>
  `<button role="switch" aria-checked="${value}" aria-label="${attr(label)}" class="switch" data-toggle="${key}"><i></i></button>`;
const select = (key, value, pairs, label) =>
  `<span class="select-wrap"><select data-pref="${key}" aria-label="${attr(label)}">${opts(pairs, value)}</select>${icon("ChevronsUpDown", 13)}</span>`;
const input = (key, value, label, placeholder = "", area = false) =>
  area
    ? `<textarea data-pref="${key}" aria-label="${attr(label)}" rows="3" placeholder="${attr(placeholder)}">${esc(value || "")}</textarea>`
    : `<input data-pref="${key}" aria-label="${attr(label)}" value="${attr(value || "")}" placeholder="${attr(placeholder)}">`;
const themes = () => [
  ["system", t("System")],
  ["slate", t("Slate")],
  ["dark", t("Warm dark")],
  ["light", t("Light")],
];
const languages = () => [
  ["system", t("System")],
  ["en", "English"],
  ["zh-Hant", "繁體中文"],
];
const sounds = () => [
  ["none", t("None")],
  ["chime", t("Chime")],
  ["glass", "Glass"],
  ["pop", "Pop"],
  ["ping", "Ping"],
];
export const zoomSteps = [70, 80, 90, 100, 110, 120, 130, 140, 150, 160];
export const compact = (n) =>
  n == null
    ? "—"
    : Intl.NumberFormat("en", {
        notation: "compact",
        maximumFractionDigits: 1,
      }).format(n);

function githubControls() {
  const g = identity();
  const state = {
    checking: L("Checking for GitHub CLI…", "正在偵測 GitHub CLI⋯"),
    missing: L("GitHub CLI is not installed.", "尚未安裝 GitHub CLI。"),
    connected: g.profile?.login ? "@" + g.profile.login : "",
    unavailable: L(
      "Sign in to GitHub or check your connection.",
      "請登入 GitHub，或檢查網路連線。",
    ),
    offline: L("GitHub is currently unreachable.", "目前無法連上 GitHub。"),
  };
  const next =
    g.status === "missing"
      ? g.brew
        ? ["install", L("Install with Homebrew", "以 Homebrew 安裝")]
        : ["download", L("Download GitHub CLI", "下載 GitHub CLI")]
      : ["login", L("Sign in with gh", "使用 gh 登入")];
  return `<div class="gh-status">${portrait(g.profile?.avatar, "GitHub", "Github")}<div><strong>${esc(g.profile?.name || "GitHub CLI")}</strong><small aria-live="polite">${esc(state[g.status] || "")}</small></div>${g.status === "connected" ? icon("CircleCheck", 19) : ""}</div><div class="gh-actions">${!["connected", "checking"].includes(g.status) ? command("gh-" + next[0], next[1], "ExternalLink") : ""}${command("gh-refresh", t("Refresh"), "RefreshCw")}</div>`;
}
export function createSettings(ctx) {
  const { s, save, changeZoom, underlay, act } = ctx;
  const el = $("#experience");
  let screen = "",
    page = "general",
    tab = "Scripts",
    query = "",
    step = 0,
    found = [],
    usage = null,
    feedback = "",
    serial = 0,
    previousFocus = null;
  const open = () => !!screen;
  const repository = () => s.repos.find((r) => r.id === page);
  const rp = (id, key) =>
    s.repoPrefs?.find((p) => p.repo === id && p.key === key)?.value || "";
  const flags = {
    long_paste: true,
    usage_strip: true,
    rainbow: true,
    artifacts: true,
  };
  const val = (k, def = "") => s.settings[k] ?? def;
  const on = (k) => val(k, flags[k] ? "on" : "off") === "on";
  const switches = (k, title, desc = "", hint = "") =>
    line(title, desc, toggle(k, on(k), title), hint);
  function content(id, repoTab = tab) {
    const form = (key, label, desc, defaultValue, pairs) =>
      line(label, desc, select(key, val(key, defaultValue), pairs, label));
    switch (id) {
      case "general":
        return (
          form(
            "send_key",
            L("Send messages with", "傳送訊息快捷鍵"),
            L(
              "Choose which key combination sends messages.",
              "選擇送出聊天訊息的按鍵組合。",
            ),
            "enter",
            [
              ["enter", "Enter"],
              ["command", "⌘ Enter"],
            ],
          ).replace(
            "</p>",
            "</p><small>" +
              L("Use ⇧↵ for new lines", "使用 ⇧↵ 換行") +
              "</small>",
          ) +
          form(
            "followup",
            L("Follow-up behavior", "後續訊息行為"),
            L(
              "Queue the next message, or interrupt the running CLI turn and continue with your follow-up.",
              "將訊息排在目前回合之後，或中斷執行中的 CLI 回合並接續新指示。",
            ),
            "queue",
            [
              ["queue", L("Queue", "加入佇列")],
              ["interrupt", L("Interrupt & continue", "中斷並接續")],
            ],
          ) +
          switches(
            "notifications",
            L("Agent notifications", "代理通知"),
            L(
              "Notify me when a chat finishes while this window is in the background.",
              "視窗在背景時，於聊天回合結束後通知我。",
            ),
          ) +
          form(
            "update_mode",
            L("Software updates", "軟體更新"),
            L(
              "Automatic updates download in the background and apply the next time you open NAC.",
              "自動更新會在背景下載，等你下次開啟 NAC 時套用。",
            ),
            "notify",
            [
              ["notify", L("Notify me", "只提醒")],
              ["auto", L("Automatic", "自動更新")],
              ["manual", L("Manual", "手動更新")],
            ],
          ) +
          line(
            L("NAC version", "NAC 版本"),
            updateStatus().message || "NAC",
            command(
              "check-updates",
              L("Check for updates", "檢查更新"),
              "RefreshCw",
              updateStatus().disabled ? "disabled" : "",
            ),
          ) +
          line(
            L("Completion sound", "完成音效"),
            L(
              "Choose what plays when an agent finishes working in a chat.",
              "選擇代理完成聊天回合時播放的聲音。",
            ),
            select(
              "sound",
              val("sound", "none"),
              sounds(),
              L("Completion sound", "完成音效"),
            ) + command("sound-test", t("Test"), "Volume2"),
          ) +
          line(
            L("Full disk access permissions", "完整磁碟取用權限"),
            L(
              "Review this app’s permissions in macOS Privacy & Security.",
              "在 macOS「隱私權與安全性」檢視本程式的權限。",
            ),
            command(
              "disk",
              L("Open System Settings", "開啟系統設定"),
              "ExternalLink",
            ),
          ) +
          switches(
            "manual_order",
            L("Arrange workspaces manually", "手動排列工作區"),
            L(
              "Drag a workspace within its sidebar group to reorder it.",
              "在側欄分組內拖曳工作區即可調整順序。",
            ),
          ) +
          switches(
            "long_paste",
            L("Auto-convert long text", "自動轉換長文字"),
            L(
              "Convert pasted text over 5,000 characters into a text attachment.",
              "將超過 5,000 個字元的貼上內容轉為文字附件。",
            ),
          ) +
          switches(
            "strip_praise",
            L(
              "I'm not absolutely right, thank you very much",
              "略過過度肯定的開場白",
            ),
            L(
              "Strip “You’re absolutely right!” from the start of AI replies.",
              "隱藏 AI 回覆開頭的「You’re absolutely right!」。",
            ),
          )
        );
      case "appearance":
        return (
          form(
            "theme",
            t("Theme"),
            L(
              "Choose the colors used throughout your workspace.",
              "選擇工作區使用的配色。",
            ),
            "system",
            themes(),
          ) +
          form(
            "language",
            t("Language"),
            L("Choose the display language for NAC.", "選擇 NAC 的介面語言。"),
            "system",
            languages(),
          ) +
          line(
            L("Interface zoom", "介面縮放"),
            L(
              "Scale the whole window, including the sidebar and composer.",
              "一併縮放側欄、對話與輸入區。",
            ),
            select(
              "zoom",
              val("zoom", "100"),
              zoomSteps.map((n) => [String(n), n + "%"]),
              L("Interface zoom", "介面縮放"),
            ),
            "⌘ −　⌘ +　⌘ 0",
          ) +
          form(
            "motion",
            L("Transitions", "畫面轉場"),
            L(
              "Animate navigation and dialogs unless Reduce Motion is on in macOS. Choose Off for instant transitions.",
              "切換畫面或開啟對話框時播放動畫，並遵循 macOS 的「減少動態效果」設定。選擇「關閉」即可立即切換。",
            ),
            "system",
            [
              ["system", t("System")],
              ["off", t("Off")],
            ],
          ) +
          switches(
            "usage_strip",
            L("Show composer status", "顯示輸入區狀態"),
            L(
              "Show the usage and context reported by the CLI.",
              "顯示 CLI 回報的用量與上下文。",
            ),
          ) +
          switches(
            "rainbow",
            L("Composer focus outline", "輸入區焦點外框"),
            L(
              "Use a colored outline while composing a message.",
              "撰寫訊息時，以彩色外框標示焦點。",
            ),
          )
        );
      case "account":
        return (
          githubControls() +
          line(
            L("GitHub authentication", "GitHub 認證"),
            L(
              "NAC uses the active github.com account in gh. Credentials stay with GitHub CLI.",
              "沿用 gh 目前的 github.com 帳號，憑證由 GitHub CLI 管理。",
            ),
            command("gh-refresh", L("Check connection", "檢查連線")),
          ) +
          line(
            L("First-run guide", "初次使用導覽"),
            L(
              "Revisit appearance, workspace navigation and GitHub setup.",
              "重新查看外觀、工作區操作與 GitHub 設定。",
            ),
            command("guide", L("Open guide", "開啟導覽")),
          )
        );
      case "usage": {
        const u = usage?.total || {};
        return (
          line(
            L("Reported turns", "有用量紀錄的回合"),
            L(
              "Locally recorded from completed CLI turns.",
              "由已完成的 CLI 回合在本機記錄。",
            ),
            String(u.turns ?? 0),
          ) +
          line(L("Input tokens", "輸入 token"), "", compact(u.input)) +
          line(L("Output tokens", "輸出 token"), "", compact(u.output)) +
          line(
            L("Reported cost", "已回報費用"),
            L(
              "Only providers that return an actual cost contribute a value.",
              "僅計入供應商實際回報的費用。",
            ),
            u.cost == null ? "—" : "US$" + u.cost.toFixed(2),
          ) +
          (usage?.providers || [])
            .map((p) =>
              line(
                providers[p.provider] || p.provider,
                L("Input / output tokens", "輸入／輸出 token"),
                compact(p.input) + " / " + compact(p.output),
              ),
            )
            .join("")
        );
      }
      case "shortcuts":
        return (
          shortcutRows
            .map(([a, k]) => line(t(a), "", `<kbd>${esc(k)}</kbd>`))
            .join("") +
          line(
            t("Send message"),
            "",
            val("send_key") === "command" ? "⌘ ↵" : "↵",
          ) +
          line(t("New line"), "", "⇧ ↵")
        );
      case "models":
        return (
          form(
            "provider",
            L("Default agent", "預設代理"),
            L(
              "Used when creating a workspace or starting a chat.",
              "建立工作區或聊天時使用的代理。",
            ),
            "codex",
            Object.entries(providers),
          ) +
          Object.entries(providers)
            .map(([k, n]) =>
              line(
                n,
                L("Model ID passed to this CLI.", "傳給此 CLI 的模型 ID。"),
                input(
                  "model_" + k,
                  val("model_" + k, s.settings.model || ""),
                  n,
                  t("CLI default"),
                ),
              ),
            )
            .join("") +
          form(
            "effort",
            L("Codex reasoning effort", "Codex 推理強度"),
            "",
            "",
            [
              ["", t("CLI default")],
              ["low", "Low"],
              ["medium", "Medium"],
              ["high", "High"],
              ["xhigh", "Extra high"],
            ],
          )
        );
      case "artifacts":
        return (
          switches(
            "artifacts",
            L("Show workspace artifacts", "顯示工作區成品"),
            L(
              "List local HTML artifacts in the Checks panel. Open an artifact in Safari to interact with it.",
              "在檢查面板列出本機 HTML 成品，點選後可在 Safari 操作。",
            ),
          ) +
          line(
            L("Workspace directory", "工作區目錄"),
            "",
            "<code>.context/artifacts/</code>",
          )
        );
      case "git":
        return (
          line(
            L("Default base branch", "預設起始分支"),
            L(
              "Leave empty to use the repository’s default branch.",
              "留空時使用儲存庫的預設分支。",
            ),
            input(
              "default_base",
              val("default_base"),
              t("Start from"),
              "origin/main",
            ),
          ) +
          line(
            L("New branch prefix", "新分支前綴"),
            L(
              "Applied when suggesting a branch for a new workspace.",
              "用於產生新工作區的建議分支名稱。",
            ),
            input(
              "branch_prefix",
              val("branch_prefix", "work/"),
              t("Branch"),
              "work/",
            ),
          )
        );
      case "agents":
        return Object.entries(providers)
          .map(([k, n]) => {
            const p = found.find((x) => x.id === k);
            return line(
              n,
              p?.path ||
                L(
                  "CLI not detected. Choose an installed executable.",
                  "未偵測到 CLI，可指定已安裝的執行檔。",
                ),
              input(k, val(k), n + " CLI", L("Automatic", "自動偵測")),
            );
          })
          .join("");
      case "environment":
        return (
          line(
            L("Environment file", "環境變數檔"),
            L(
              "Load NAME=value entries for local agents, terminals and scripts. Only the file path is saved.",
              "為本機代理、終端與腳本載入 NAME=value。設定只保存檔案路徑。",
            ),
            input("env_file", val("env_file"), ".env", "/path/to/.env"),
          ) +
          line(
            L("Default SSH destination", "預設 SSH 目的地"),
            "",
            input("ssh", val("ssh"), "SSH", "user@host"),
          ) +
          line(
            L("OpenSSH configuration", "OpenSSH 設定檔"),
            "",
            input("ssh_config", val("ssh_config"), "OpenSSH", "~/.ssh/config"),
          )
        );
      case "experimental":
        return switches(
          "tools_open",
          L("Expand tool activity", "展開工具活動"),
          L(
            "Open tool call groups automatically when reading a chat.",
            "閱讀聊天時自動展開工具呼叫群組。",
          ),
        );
      default: {
        const r = s.repos.find((r) => r.id === id);
        if (!r) return "";
        const tabs = ["Environment", "Git", "Scripts", "Actions", "Misc"];
        let html = `<nav class="pref-tabs">${tabs.map((k) => `<button data-repotab="${k}" class="${k === repoTab ? "on" : ""}">${t(k)}</button>`).join("")}</nav>`;
        if (repoTab === "Environment")
          html += line(
            L("Repository environment file", "儲存庫環境檔"),
            L(
              "Overrides the personal environment file for this repository.",
              "覆寫此儲存庫使用的個人環境變數檔。",
            ),
            input(
              "repo.env_file",
              rp(id, "env_file"),
              ".env",
              L("Use personal setting", "沿用個人設定"),
            ),
          );
        if (repoTab === "Git")
          html +=
            line(
              L("Branch new workspaces from", "新工作區的起始分支"),
              "",
              input(
                "repo.base",
                rp(id, "base"),
                t("Branch"),
                val("default_base", "origin/main"),
              ),
            ) +
            line(
              L("New branch prefix", "新分支前綴"),
              "",
              input(
                "repo.prefix",
                rp(id, "prefix"),
                t("Branch"),
                val("branch_prefix", "work/"),
              ),
            ) +
            line(
              "GitHub",
              identity().repos?.[id]?.slug ||
                L(
                  "A github.com origin is required.",
                  "需要 github.com 的 origin。",
                ),
              command("repo-github", t("Issues & PRs"), "Github"),
            );
        if (repoTab === "Scripts")
          html +=
            line(
              t("Setup command"),
              L("Runs after creating a worktree.", "建立 worktree 後執行。"),
              input("repo.setup", r.setup, t("Setup command"), "npm ci", true),
            ) +
            line(
              L("Archive command", "封存指令"),
              L(
                "Run in the worktree before archiving. A failed command keeps the workspace open.",
                "封存前在工作樹內執行。指令失敗時會保留工作區。",
              ),
              input(
                "repo.archive_script",
                rp(id, "archive_script"),
                L("Archive command", "封存指令"),
                "",
                true,
              ),
            );
        if (repoTab === "Actions")
          html += line(
            t("Run action"),
            L(
              "Start or stop the workspace action with ⌘R.",
              "使用 ⌘R 啟動或停止工作區指令。",
            ),
            input(
              "repo.action",
              r.action,
              t("Run action"),
              "npm run dev",
              true,
            ),
          );
        if (repoTab === "Actions")
          html += line(
            L("Run mode", "執行模式"),
            L(
              "Choose whether workspaces of this repository may run the action at the same time.",
              "控制同一儲存庫的多個工作區是否可同時執行指令。",
            ),
            select(
              "repo.run_mode",
              rp(id, "run_mode") || "concurrent",
              [
                ["concurrent", L("Concurrent", "可並行")],
                ["single", L("One at a time", "一次一個")],
              ],
              L("Run mode", "執行模式"),
            ),
          );
        if (repoTab === "Misc")
          html +=
            line(
              L("Repository icon", "儲存庫圖示"),
              L(
                "Use the repository owner’s GitHub avatar when connected.",
                "連線後可使用此儲存庫擁有者的 GitHub 頭貼。",
              ),
              select(
                "repo.icon",
                rp(id, "icon") || "owner",
                [
                  ["owner", L("Owner avatar", "擁有者頭貼")],
                  ["folder", L("Folder", "資料夾")],
                ],
                t("Repository"),
              ),
            ) +
            line(L("Root path", "根目錄"), "", `<code>${esc(r.path)}</code>`);
        return html;
      }
    }
  }
  function nav() {
    const groups = [
      ...pages,
      [t("Repositories"), s.repos.map((r) => [r.id, r.name, "repo"])],
      ["More", [["experimental", "Experimental", "FlaskConical"]]],
    ];
    return groups
      .filter(([, rows]) => rows.length)
      .map(
        ([group, rows]) =>
          `<div class="pref-group">${t(group)}</div>${rows
            .map(
              ([id, title, glyph]) =>
                `<button type="button" class="pref-link ${page === id && !query ? "current" : ""}" data-page="${attr(id)}">${
                  glyph === "repo"
                    ? repoPortrait(
                        s.repos.find((r) => r.id === id),
                        s.repoPrefs,
                      )
                    : icon(glyph, 17)
                }<span>${esc(glyph === "repo" ? title : t(title))}</span></button>`,
            )
            .join("")}`,
      )
      .join("");
  }
  const pageTitle = (id) =>
    s.repos.find((r) => r.id === id)?.name ||
    t(
      [...pages.flatMap(([, r]) => r), ["experimental", "Experimental"]].find(
        (r) => r[0] === id,
      )?.[1] || "General",
    );
  function paintBody(enter = false) {
    const b = el.querySelector(".pref-main");
    if (!b) return;
    const restoreFocus = rememberFocus(b);
    if (query) {
      const needle = query.toLocaleLowerCase(),
        ids = [
          ...pages.flatMap(([, r]) => r.map((v) => v[0])),
          "experimental",
          ...s.repos.map((r) => r.id),
        ];
      const results = ids.flatMap((id) => {
        const isRepo = s.repos.some((r) => r.id === id);
        const sections = isRepo
          ? ["Environment", "Git", "Scripts", "Actions", "Misc"]
          : [null];
        return sections.flatMap((section) => {
          const tmp = document.createElement("div");
          tmp.innerHTML = content(id, section);
          const labels = [...tmp.querySelectorAll(".pref-row")]
            .filter((r) =>
              r
                .querySelector(".pref-copy")
                .textContent.toLocaleLowerCase()
                .includes(needle),
            )
            .map((r) => r.querySelector("h3").textContent);
          const title = pageTitle(id) + (section ? " · " + t(section) : "");
          return title.toLocaleLowerCase().includes(needle) || labels.length
            ? [{ id, title, section, labels }]
            : [];
        });
      });
      b.innerHTML = `<h1>${t("Search settings")}</h1>${results.map(({ id, title, section, labels }) => `<button class="pref-result" data-page="${attr(id)}" data-target-tab="${attr(section || "")}"><strong>${esc(title)}</strong><span>${esc(labels.join(" · "))}</span>${icon("ChevronRight")}</button>`).join("") || `<p>${t("No matches.")}</p>`}`;
      restoreFocus();
      return;
    }
    b.innerHTML = `<h1>${esc(pageTitle(page))}</h1>${content(page)}`;
    restoreFocus();
    if (enter) animatePaneIn(el.querySelector(".pref-scroll"));
  }
  function paint(enter = false) {
    if (screen === "guide") {
      paintGuide();
      return;
    }
    if (!screen) return;
    const restoreFocus = rememberFocus(el);
    el.innerHTML = `<div class="pref-shell"><aside class="pref-rail"><header data-tauri-drag-region>${command("back", t("Back"), "ArrowLeft")}</header><div class="pref-machine">${portrait(identity().profile?.avatar, machineName(), "Monitor")}${esc(machineName())}</div><label class="pref-search">${icon("Search", 16)}<input id="settings-search" value="${attr(query)}" placeholder="${t("Search settings")}"><kbd>⌘ F</kbd></label><nav>${nav()}</nav></aside><div class="pref-sheet"><div class="pref-titlebar" data-tauri-drag-region></div><main class="pref-scroll"><div class="pref-main"></div></main></div></div>`;
    paintBody(enter);
    el.querySelector("#settings-search").oninput = (e) => {
      query = e.target.value;
      paintBody();
    };
    restoreFocus();
  }
  function activate(next) {
    if (!screen) previousFocus = document.activeElement;
    screen = next;
    el.hidden = false;
    $("#layout").inert = true;
    $("#layout").setAttribute("aria-hidden", "true");
    el.dataset.screen = next;
    el.setAttribute(
      "aria-label",
      next === "guide" ? L("First-run guide", "初次使用導覽") : t("Settings"),
    );
  }
  async function show(id = "general", repoTab = "Scripts") {
    if ($("#dialog").open) $("#dialog").close();
    activate("settings");
    page = id || "general";
    tab = repoTab;
    query = "";
    paint(true);
    el.querySelector("[data-x=back]")?.focus({ preventScroll: true });
    const token = ++serial;
    const result = await Promise.all([call("providers"), call("usage")]);
    if (token !== serial || screen !== "settings") return;
    [found, usage] = result;
    if (["agents", "usage"].includes(page)) paintBody();
    refreshIdentity().catch(toast);
  }
  async function close() {
    if (!screen) return;
    if (document.activeElement?.matches("#experience [data-pref]"))
      document.activeElement.blur();
    await writes;
    if (screen === "guide") await save("onboarding", "1");
    serial++;
    screen = "";
    el.hidden = true;
    el.innerHTML = "";
    $("#layout").inert = false;
    $("#layout").removeAttribute("aria-hidden");
    await underlay();
    if (previousFocus?.isConnected)
      previousFocus.focus({ preventScroll: true });
    previousFocus = null;
  }
  function choiceCards(key, items, selected) {
    return `<div class="theme-options">${items.map(([v, label]) => `<button type="button" data-choice="${key}" data-value="${v}" aria-pressed="${v === selected}" class="theme-sample ${v === selected ? "chosen" : ""}"><span class="sample-panes sample-${v}"><i></i><i></i><i></i></span><span>${esc(label)} ${v === selected ? icon("Check", 14) : ""}</span></button>`).join("")}</div>`;
  }
  function paintGuide(enter = false) {
    const restoreFocus = rememberFocus(el);
    const titles = [
      L("Make yourself at home", "設定你的工作環境"),
      L("Your workspace, in three panes", "認識工作區的三個面板"),
      L("Connect GitHub", "連接 GitHub"),
    ];
    const body =
      step === 0
        ? `<p>${L("Choose how NAC looks on this Mac.", "選擇在這台 Mac 上使用的語言和配色。")}</p>${line(t("Language"), "", select("language", val("language", "system"), languages(), t("Language")))}<h3>${t("Theme")}</h3>${choiceCards("theme", themes(), val("theme", "system"))}`
        : step === 1
          ? `<div class="tour-preview" aria-hidden="true"><div><b>${icon("FolderGit2", 15)} orbit</b><i></i><i></i></div><div><i></i><i></i><i></i><span></span></div><div><b>${icon("Files", 13)}</b><i></i><i></i><b>${icon("Terminal", 13)}</b></div></div>
    ${[
      [
        L("Workspaces", "工作區"),
        L(
          "Open a repository or SSH project from the sidebar.",
          "從側欄開啟儲存庫或 SSH 專案。",
        ),
      ],
      [
        L("Chat & review", "聊天與檢閱"),
        L(
          "Work with a CLI agent and review its changes in the center.",
          "在中央與 CLI 代理對話，檢閱程式碼變更。",
        ),
      ],
      [
        L("Files & terminal", "檔案與終端"),
        L(
          "The inspector follows the selected project, including its remote shell.",
          "右側顯示目前專案的檔案，終端會跟著切到相同的遠端目錄。",
        ),
      ],
    ]
      .map(
        ([h, p]) =>
          `<div class="tour-line"><strong>${h}</strong><span>${p}</span></div>`,
      )
      .join("")}`
          : `<p>${L("Use GitHub CLI to show repository owners, browse issues and review pull requests.", "使用 GitHub CLI 顯示儲存庫擁有者，瀏覽議題和拉取請求。")}</p>${githubControls()}${feedback ? `<p role="status">${esc(feedback)}</p>` : ""}`;
    el.innerHTML = `<div class="guide-chrome" data-tauri-drag-region></div><div class="guide-wrap"><section class="guide-card"><div class="guide-progress" aria-label="${step + 1} / 3">${titles.map((title, i) => `<span class="${i <= step ? "done" : ""}" title="${title}"></span>`).join("")}</div><div class="guide-step" data-step="${step}"><h1 tabindex="-1">${titles[step]}</h1>${body}</div><footer>${step ? command("prev", t("Back"), "ArrowLeft") : command("finish", L("Skip setup", "略過設定"))}<span></span><button class="primary" data-x="${step === 2 ? "finish" : "next"}">${step === 2 ? L("Open workspace", "進入工作區") : L("Continue", "繼續")}${icon("ArrowRight", 15)}</button></footer></section></div>`;
    restoreFocus();
    if (enter) animatePaneIn(el.querySelector(".guide-step"));
  }
  function guide() {
    activate("guide");
    step = 0;
    feedback = "";
    paintGuide(true);
    refreshIdentity().catch(toast);
  }
  async function mutate(key, value, owner) {
    if (
      key === "notifications" &&
      value === "on" &&
      !(await call("notification_permission"))
    ) {
      toast(
        L(
          "Allow notifications in System Settings to enable this option.",
          "請先在系統設定中允許通知。",
        ),
      );
      return;
    }
    if (key === "zoom") {
      await changeZoom(Number(value));
    } else if (key.startsWith("repo.")) {
      const r = s.repos.find((r) => r.id === owner),
        k = key.slice(5);
      if (!r) return;
      if (["setup", "action"].includes(k)) {
        await call("repo_settings", {
          repo: r.id,
          setup: k === "setup" ? value : r.setup,
          action: k === "action" ? value : r.action,
        });
        r[k] = value;
      } else {
        await call("repo_pref", { repo: r.id, key: k, value });
        s.repoPrefs = (s.repoPrefs || []).filter(
          (p) => !(p.repo === r.id && p.key === k),
        );
        s.repoPrefs.push({ repo: r.id, key: k, value });
      }
    } else {
      await save(key, value);
    }
    if (screen === "guide" || ["language", "theme"].includes(key)) {
      paint();
    } else if (screen === "settings") {
      if (key === "zoom") paintBody();
      else
        el.querySelector('[data-toggle="' + key + '"]')?.setAttribute(
          "aria-checked",
          String(on(key)),
        );
    }
  }
  let writes = Promise.resolve();
  function update(k, v) {
    const owner = repository()?.id;
    writes = writes.then(() => mutate(k, v, owner)).catch(toast);
    return writes;
  }
  el.addEventListener("change", (e) => {
    const target = e.target;
    if (target.dataset.pref) update(target.dataset.pref, target.value);
  });
  el.addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    e.preventDefault();
    try {
      if (b.dataset.page) {
        const changed = page !== b.dataset.page || !!query;
        page = b.dataset.page;
        tab = b.dataset.targetTab || "Scripts";
        query = "";
        paint(changed);
        return;
      }
      if (b.dataset.repotab) {
        const changed = tab !== b.dataset.repotab;
        tab = b.dataset.repotab;
        paintBody(changed);
        return;
      }
      if (b.dataset.toggle) {
        await update(b.dataset.toggle, on(b.dataset.toggle) ? "off" : "on");
        return;
      }
      if (b.dataset.choice) {
        await update(b.dataset.choice, b.dataset.value);
        return;
      }
      const x = b.dataset.x;
      if (x === "check-updates") {
        await checkUpdates();
        return;
      }
      if (x === "back" || x === "finish") {
        await writes;
        await close();
        return;
      }
      if (x === "guide") {
        guide();
        return;
      }
      if (x === "next" || x === "prev") {
        step += x === "next" ? 1 : -1;
        paintGuide(true);
        el.querySelector("h1")?.focus({ preventScroll: true });
        return;
      }
      if (x === "disk") {
        await call("disk_settings");
        return;
      }
      if (x === "sound-test") {
        await call("sound", {
          name: val("sound", "none"),
        });
        return;
      }
      if (x === "repo-github") {
        const repo = page;
        await close();
        await act("github-items", { dataset: { repo } });
        return;
      }
      if (x === "gh-refresh") {
        b.disabled = true;
        await refreshIdentity(true);
        return;
      }
      if (x?.startsWith("gh-")) {
        b.disabled = true;
        await call("github_setup", { kind: x.slice(3) });
        feedback = L(
          "Complete setup in Terminal, then return here to refresh.",
          "請在終端機完成設定，回到此處即可重新偵測。",
        );
        if (screen === "guide") paintGuide();
        else {
          paintBody();
          toast(feedback);
        }
        return;
      }
    } catch (error) {
      b.disabled = false;
      toast(error);
    }
  });
  observeIdentity(() => {
    if (screen === "guide" && step === 2) paintGuide();
    else if (screen === "settings" && page === "account") paintBody();
    if (screen === "settings") {
      const navEl = el.querySelector(".pref-rail nav");
      if (navEl) {
        const restoreFocus = rememberFocus(navEl);
        navEl.innerHTML = nav();
        restoreFocus();
      }
      const m = el.querySelector(".pref-machine");
      if (m)
        m.innerHTML =
          portrait(identity().profile?.avatar, machineName(), "Monitor") +
          esc(machineName());
    }
  });
  return {
    show,
    guide,
    open,
    close,
    refresh: () => {
      if (open()) paint();
    },
    key(e) {
      if (!open()) return false;
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "f" &&
        screen === "settings"
      ) {
        e.preventDefault();
        el.querySelector("#settings-search")?.focus();
        return true;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        if (query) {
          query = "";
          paint();
        } else close().catch(toast);
        return true;
      }
      return false;
    },
  };
}
