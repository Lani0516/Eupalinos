import { listKeys } from "./picker.js";
import { choiceField } from "./choice-field.js";
import { agentLogo, $, esc, icon, call, providers, toast } from "./common.js";
import { checkUpdates, updateStatus } from "./updates.js";
import { L, t } from "./locale.js";
import { open as choosePath } from "@tauri-apps/plugin-dialog";
import { shortcuts, filterShortcuts, usageSummary } from "./settings-lists.js";
import { animatePaneIn } from "./motion.js";
import {
  identity,
  machineName,
  portrait,
  repoPortrait,
  refreshIdentity,
  observeIdentity,
} from "./identity.js";

import { hasCatalog } from "./model-catalog.js";
import { mountModelPresets } from "./model-presets.js";
import { updatePresets } from "./model-choice.js";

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
      ["agents", "Agents", "Cpu"],
      ["environment", "Environment", "KeyRound"],
    ],
  ],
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
        "data-agent",
        "data-browse",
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
const toggle = (key, value, label) =>
  `<button role="switch" aria-checked="${value}" aria-label="${attr(label)}" class="switch" data-toggle="${key}"><i></i></button>`;
const select = (pref, value, items, label) =>
  choiceField({ pref, value, items, label });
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
  return `<div class="gh-connection"><div class="gh-status">${portrait(g.profile?.avatar, "GitHub", "Github")}<div><strong>${esc(g.profile?.name || "GitHub CLI")}</strong><small aria-live="polite">${esc(state[g.status] || "")}</small></div>${g.status === "connected" ? icon("CircleCheck", 19) : ""}</div><div class="gh-actions">${!["connected", "checking"].includes(g.status) ? command("gh-" + next[0], next[1], "ExternalLink") : ""}${command("gh-refresh", t("Refresh"), "RefreshCw")}</div></div>`;
}
export function createSettings(ctx) {
  const { s, save, changeZoom, underlay, act } = ctx;
  const el = $("#experience");
  let screen = "",
    page = "general",
    tab = "Scripts",
    query = "",
    step = 0,
    agentPage = s.settings.provider || "codex",
    shortcutQuery = "",
    found = null,
    providerRequest = 0,
    providerError = "",
    usageError = "",
    usage = null,
    feedback = "",
    serial = 0,
    previousFocus = null,
    afterClose = null;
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
  function pathControl(key, value, label, placeholder) {
    return `<div class="path-control">${input(key, value, label, placeholder)}<button type="button" class="pref-button" data-browse="${attr(key)}" aria-label="${attr(L("Browse for ", "瀏覽並選擇") + label)}" title="${t("Browse…")}">${icon("FolderOpen", 16)}</button></div>`;
  }
  function storageFolder() {
    const label = L("Workspace folder", "工作區根目錄");
    return line(
      label,
      L(
        "New checkouts are created under projects in this folder.",
        "新工作區會放在此資料夾的 projects 目錄下。",
      ),
      pathControl("storage_root", val("storage_root"), label, "~/Eupalinos"),
    );
  }
  function detection(id = agentPage) {
    const path = found?.find((p) => p.id === id)?.path;
    const label =
      providerError ||
      (!found
        ? L("Checking…", "正在檢查⋯")
        : path
          ? L("Executable found", "已找到執行檔")
          : L("Executable not found", "找不到執行檔"));
    return `<span class="agent-state${path ? " detected" : ""}">${icon(path ? "CircleCheck" : "SquareTerminal", 19)}<span><strong>${esc(label)}</strong>${path ? `<code>${esc(path)}</code>` : ""}</span></span>${command("check-agent", t("Refresh"), "RefreshCw")}`;
  }
  async function detectProviders() {
    const request = ++providerRequest;
    try {
      const result = await call("providers");
      if (request !== providerRequest) return;
      found = result;
      providerError = "";
    } catch (e) {
      if (request !== providerRequest) return;
      found = null;
      providerError = L("Couldn’t check executables", "無法檢查執行檔");
    }
    const slot = el.querySelector(".agent-detection");
    if (slot) {
      const focus = rememberFocus(slot);
      slot.innerHTML = detection();
      focus();
    }
  }
  function content(id, repoTab = tab, provider = agentPage) {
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
              "Automatic updates download in the background and apply the next time you open Eupalinos.",
              "自動更新會在背景下載，等你下次開啟 Eupalinos 時套用。",
            ),
            "notify",
            [
              ["notify", L("Notify me", "只提醒")],
              ["auto", L("Automatic", "自動更新")],
              ["manual", L("Manual", "手動更新")],
            ],
          ) +
          line(
            L("Eupalinos version", "Eupalinos 版本"),
            updateStatus().message || "Eupalinos",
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
          `<div class="pref-row theme-row"><div class="pref-copy"><h3>${t("Theme")}</h3></div>${choiceCards("theme", themes(), val("theme", "system"))}</div>` +
          form(
            "language",
            t("Language"),
            L(
              "Choose the display language for Eupalinos.",
              "選擇 Eupalinos 的介面語言。",
            ),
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
            L("Ultra composer outline", "Ultra 彩虹外框"),
            L(
              "Show a rainbow outline when reasoning effort is Ultra.",
              "推理強度設為 Ultra 時，顯示彩虹外框。",
            ),
          )
        );
      case "account":
        return (
          githubControls() +
          `<p class="pref-note">${L("Eupalinos uses your active GitHub CLI account to read issues and pull requests.", "Eupalinos 使用目前的 GitHub CLI 帳號讀取議題與拉取請求。")}</p>` +
          line(
            L("First-run guide", "初次使用導覽"),
            L(
              "Revisit appearance, workspace navigation and GitHub setup.",
              "重新查看外觀、工作區操作與 GitHub 設定。",
            ),
            command("guide", L("Open guide", "開啟導覽")),
          )
        );
      case "usage":
        return usageError
          ? `<p class="pref-note" role="alert">${esc(usageError)}</p>${command("reload-usage", t("Refresh"), "RefreshCw")}`
          : usageSummary(usage);
      case "shortcuts":
        return shortcuts(val("send_key", "enter"));
      case "models":
        return (
          `<section class="model-presets" aria-label="${L("Available models, reasoning effort and speed", "可用模型、推理強度與速度")}"></section>` +
          `<h2 class="pref-section">${L("Defaults when the preset list is empty", "預設清單空白時使用")}</h2>` +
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
          `<details class="model-overrides-other"><summary>${L("Other agent model overrides", "其他代理的自訂模型")}</summary><div class="pref-list">${Object.entries(
            providers,
          )
            .filter(([k]) => !hasCatalog(k))
            .map(([k, n]) => {
              const model = val("model_" + k, s.settings.model || "");
              return `<details class="model-override"><summary><span>${agentLogo(k)}${n}</span><span data-model-value="${k}">${esc(model || t("CLI default"))}</span>${icon("ChevronDown", 14)}</summary>${line(
                L(n + " model ID", n + " 模型 ID"),
                L(
                  "Leave empty to use this agent’s default.",
                  "留空即可沿用此代理的預設模型。",
                ),
                input("model_" + k, model, n, t("CLI default")),
              )}</details>`;
            })
            .join("")}</div></details>`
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
            s.root?.kind === "local"
              ? s.space?.name
              : L(
                  "Open a local workspace to browse its artifacts.",
                  "開啟本機工作區即可瀏覽成品。",
                ),
            `<code>.context/artifacts/</code>`,
          ) +
          (s.root?.kind === "local" && on("artifacts")
            ? command(
                "show-checks",
                L("View in Checks", "在檢查面板中查看"),
                "ArrowRight",
              )
            : "")
        );
      case "git":
        return (
          line(
            L("Default base branch", "預設起始分支"),
            L(
              "Leave empty to use the repository’s default branch.",
              "留空時使用儲存庫的預設分支。",
            ),
            input("default_base", val("default_base"), t("Start from"), "main"),
          ) +
          line(
            L("New branch prefix", "新分支前綴"),
            L(
              "Leave blank for the agent to choose feat/, fix/ or chore/ when the project has no rule.",
              "留空且專案未指定規則時，由 agent 選用 feat/、fix/、chore/ 等前綴。",
            ),
            input("branch_prefix", val("branch_prefix"), t("Branch"), "team/"),
          )
        );
      case "agents": {
        const agent = providers[provider];
        return (
          `<nav class="pref-tabs agent-tabs" aria-label="${t("Agents")}">${Object.entries(
            providers,
          )
            .map(
              ([id, name]) =>
                `<button type="button" data-agent="${id}" class="${id === provider ? "on" : ""}" aria-pressed="${id === provider}">${agentLogo(id)}${name}</button>`,
            )
            .join(
              "",
            )}</nav><div class="agent-detection" role="status">${detection(provider)}</div>` +
          line(
            L(agent + " executable", agent + " 執行檔"),
            L(
              "Choose a CLI on this Mac, or leave the path empty for automatic detection.",
              "選擇這台 Mac 上的 CLI，或將路徑留空以自動偵測。",
            ),
            pathControl(
              provider,
              val(provider),
              agent + " CLI",
              L("Automatic", "自動偵測"),
            ),
          ) +
          command(
            "auto-agent",
            L("Use automatic detection", "使用自動偵測"),
            "Undo2",
            val(provider) ? "" : "disabled",
          )
        );
      }
      case "environment":
        return (
          storageFolder() +
          line(
            L("Environment file", "環境變數檔"),
            L(
              "Load NAME=value entries for local agents, terminals and scripts. Only the file path is saved.",
              "為本機代理、終端與腳本載入 NAME=value。設定只保存檔案路徑。",
            ),
            pathControl("env_file", val("env_file"), ".env", "/path/to/.env"),
          ) +
          line(
            L("Default SSH destination", "預設 SSH 目的地"),
            "",
            input("ssh", val("ssh"), "SSH", "user@host"),
          ) +
          line(
            L("OpenSSH configuration", "OpenSSH 設定檔"),
            "",
            pathControl(
              "ssh_config",
              val("ssh_config"),
              "OpenSSH",
              "~/.ssh/config",
            ),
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
            pathControl(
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
                val("default_base") || "main",
              ),
            ) +
            line(
              L("New branch prefix", "新分支前綴"),
              "",
              input(
                "repo.prefix",
                rp(id, "prefix"),
                t("Branch"),
                val("branch_prefix") || L("Agent default", "由 agent 決定"),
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
            line(
              L("Sidebar visibility", "側欄顯示"),
              "",
              select(
                "repo.sidebar_hidden",
                rp(id, "sidebar_hidden") || "off",
                [
                  ["off", t("Show in sidebar")],
                  ["on", t("Hide from sidebar")],
                ],
                L("Sidebar visibility", "側欄顯示"),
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
                `<button type="button" class="pref-link ${page === id && !query ? "current" : ""}" data-page="${attr(id)}" ${page === id && !query ? 'aria-current="page"' : ""}>${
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
  const searchable =
    ".pref-copy, .usage-totals dt, .usage-table th, .gh-status, .pref-note, .model-presets";
  const matchTitle = (node) =>
    node.matches(".model-presets")
      ? node
      : node.querySelector("h3, strong") || node;
  const searchText = (node) =>
    node.getAttribute("aria-label") || node.textContent;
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
          : id === "agents"
            ? Object.keys(providers)
            : [null];
        return sections.flatMap((section) => {
          const tmp = document.createElement("div");
          tmp.innerHTML = content(
            id,
            section,
            id === "agents" ? section : agentPage,
          );
          const labels = [...tmp.querySelectorAll(searchable)]
            .filter((r) => searchText(r).toLocaleLowerCase().includes(needle))
            .map((r) => searchText(matchTitle(r)));
          const title =
            pageTitle(id) +
            (section
              ? " · " + (id === "agents" ? providers[section] : t(section))
              : "");
          return title.toLocaleLowerCase().includes(needle) || labels.length
            ? [{ id, title, section, labels }]
            : [];
        });
      });
      b.innerHTML = `<h1>${t("Search settings")}</h1>${
        results
          .map(
            ({ id, title, section, labels }) =>
              `<button type="button" class="pref-result" data-page="${attr(id)}" data-target-tab="${attr(section || "")}" data-match="${attr(labels[0] || "")}"><span><strong>${esc(title)}</strong>${labels.length ? `<small>${esc(labels.join(" · "))}</small>` : ""}</span>${icon("ChevronRight", 15)}</button>`,
          )
          .join("") ||
        `<div class="pref-no-results"><p>${t("No matches.")}</p>${command("clear-search", L("Clear search", "清除搜尋"))}</div>`
      }`;
      el.querySelector("#settings-result-count").textContent = L(
        `${results.length} results`,
        `${results.length} 個結果`,
      );
      restoreFocus();
      return;
    }
    el.querySelector("#settings-result-count").textContent = "";
    b.innerHTML = `<h1 tabindex="-1">${esc(pageTitle(page))}</h1>${content(page)}`;
    const presetRoot = b.querySelector(".model-presets");
    if (presetRoot)
      mountModelPresets(presetRoot, s, (transform) => {
        const write = writes.then(() => updatePresets(s, transform));
        writes = write.catch(() => {});
        return write;
      });
    const filter = b.querySelector("#shortcut-filter");
    if (filter) {
      filter.value = shortcutQuery;
      filter.oninput = () => {
        shortcutQuery = filter.value;
        filterShortcuts(b, shortcutQuery);
      };
      filter.oninput();
    }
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
    el.innerHTML = `<div class="pref-shell"><aside class="pref-rail"><header data-tauri-drag-region>${command("back", t("Back"), "ArrowLeft")}</header><div class="pref-machine">${portrait(identity().profile?.avatar, machineName(), "Monitor")}${esc(machineName())}</div><label class="pref-search">${icon("Search", 16)}<input id="settings-search" aria-label="${t("Search settings")}" autocomplete="off" value="${attr(query)}" placeholder="${t("Search settings")}"><kbd>⌘ F</kbd></label><nav>${nav()}</nav></aside><div class="pref-sheet"><div class="pref-titlebar" data-tauri-drag-region></div><main class="pref-scroll"><span id="settings-result-count" class="sr-only" role="status"></span><div class="pref-main"></div></main></div></div>`;
    paintBody(enter);
    el.querySelector("#settings-search").oninput = (e) => {
      query = e.target.value.trim();
      const current = el.querySelector(
        `.pref-link[data-page="${CSS.escape(page)}"]`,
      );
      current?.classList.toggle("current", !query);
      if (query) current?.removeAttribute("aria-current");
      else current?.setAttribute("aria-current", "page");
      paintBody();
    };
    el.querySelector(".pref-shell").onkeydown = (e) => {
      if (query)
        listKeys(e, el.querySelector("#settings-search"), [
          ...el.querySelectorAll(".pref-result"),
        ]);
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
  async function show(id = "general", repoTab = "Scripts", onReturn) {
    if (!screen) afterClose = onReturn;
    if ($("#dialog").open) $("#dialog").close();
    activate("settings");
    page = id || "general";
    tab = repoTab;
    query = "";
    shortcutQuery = "";
    usageError = "";
    paint(true);
    (
      el.querySelector("#shortcut-filter") || el.querySelector("[data-x=back]")
    )?.focus({ preventScroll: true });
    ++serial;
    await Promise.all([detectProviders(), loadUsage()]);
    refreshIdentity().catch(toast);
  }
  async function loadUsage() {
    const token = serial;
    try {
      const result = await call("usage");
      if (token !== serial || screen !== "settings") return;
      usage = result;
      usageError = "";
    } catch (e) {
      if (token !== serial || screen !== "settings") return;
      usageError = L("Couldn’t load usage.", "無法讀取用量。");
    }
    if (page === "usage") paintBody();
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
    afterClose?.();
    afterClose = null;
  }
  function choiceCards(key, items, selected) {
    return `<div class="theme-options">${items.map(([v, label]) => `<button type="button" data-choice="${key}" data-value="${v}" aria-pressed="${v === selected}" class="theme-sample ${v === selected ? "chosen" : ""}"><span aria-hidden="true" class="theme-preview sample-${v}"><b>Aa</b><i></i><span></span></span><span>${esc(label)} ${v === selected ? icon("Check", 14) : ""}</span></button>`).join("")}</div>`;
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
        ? `<p>${L("Choose how Eupalinos looks on this Mac.", "選擇在這台 Mac 上使用的語言和配色。")}</p>${line(t("Language"), "", select("language", val("language", "system"), languages(), t("Language")))}<h3>${t("Theme")}</h3>${choiceCards("theme", themes(), val("theme", "system"))}${storageFolder()}`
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
      if (key === "zoom" || (key === "artifacts" && page === "artifacts"))
        paintBody();
      else if (Object.hasOwn(providers, key)) {
        if (page === "agents" && agentPage === key) {
          const reset = el.querySelector("[data-x=auto-agent]");
          if (reset) reset.disabled = !value;
        }
        await detectProviders();
      } else if (key.startsWith("model_")) {
        const label = el.querySelector(
          `[data-model-value="${CSS.escape(key.slice(6))}"]`,
        );
        if (label) label.textContent = value || t("CLI default");
      } else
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
        if (page === "agents" && Object.hasOwn(providers, tab)) agentPage = tab;
        query = "";
        shortcutQuery = "";
        paint(changed);
        if (b.matches(".pref-result")) {
          const match = [...el.querySelectorAll(searchable)]
            .map(matchTitle)
            .find((node) => searchText(node) === b.dataset.match);
          const destination = match || el.querySelector(".pref-main h1");
          for (
            let ancestor = destination.parentElement;
            ancestor;
            ancestor = ancestor.parentElement
          ) {
            if (ancestor.matches("details")) ancestor.open = true;
          }
          destination.tabIndex = -1;
          destination.focus({ preventScroll: true });
          destination.scrollIntoView({ block: "nearest" });
        } else if (page === "shortcuts")
          el.querySelector("#shortcut-filter").focus();
        return;
      }
      if (b.dataset.agent) {
        agentPage = b.dataset.agent;
        paintBody();
        el.querySelector(`[data-agent="${agentPage}"]`).focus({
          preventScroll: true,
        });
        return;
      }
      if (b.dataset.browse) {
        const key = b.dataset.browse,
          owner = page;
        const path = await choosePath({
          directory: key === "storage_root",
          multiple: false,
          title: b.getAttribute("aria-label"),
        });
        const field = el.querySelector(`[data-pref="${CSS.escape(key)}"]`);
        if (typeof path === "string" && page === owner && field) {
          field.value = path;
          await update(key, path);
        }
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
      if (x === "clear-search") {
        query = "";
        paint();
        el.querySelector("#settings-search").focus();
        return;
      }
      if (x === "check-agent") return await detectProviders();
      if (x === "reload-usage") return await loadUsage();
      if (x === "auto-agent") {
        const field = el.querySelector(`[data-pref="${agentPage}"]`);
        field.value = "";
        field.focus();
        return await update(agentPage, "");
      }
      if (x === "show-checks") {
        await close();
        if ($("#right-pane").inert) await act("right");
        await act("panel", { dataset: { id: "checks" } });
        $("#inspect-tabs [data-id=checks]")?.focus();
        return;
      }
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
          el.querySelector("#settings-search").focus();
        } else if (
          page === "shortcuts" &&
          shortcutQuery &&
          screen === "settings"
        ) {
          const field = el.querySelector("#shortcut-filter");
          field.value = "";
          field.oninput();
          field.focus();
        } else close().catch(toast);
        return true;
      }
      return false;
    },
  };
}
