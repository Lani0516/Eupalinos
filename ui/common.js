import { t } from "./locale.js";
import { invoke } from "@tauri-apps/api/core";
import {
  createElement,
  Zap,
  Palette,
  Keyboard,
  UserCircle,
  Cpu,
  Shapes,
  KeyRound,
  FlaskConical,
  Volume2,
  ImagePlus,
  Github,
  BarChart3,
  CheckCheck,
  BookMarked,
  Languages,
  ListEnd,
  Link2,
  CirclePlus,
  Activity,
  Archive,
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Circle,
  CircleCheck,
  CircleDot,
  CircleAlert,
  Clock3,
  CircleHelp,
  CodeXml,
  Command,
  Copy,
  CornerDownLeft,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FileCode2,
  FileDiff,
  FileText,
  FilePenLine,
  Files,
  Folder,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitCommitHorizontal,
  GitCompareArrows,
  GitPullRequest,
  History,
  House,
  Layers2,
  ListChecks,
  ListTodo,
  LoaderCircle,
  Maximize2,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings2,
  SlidersHorizontal,
  Square,
  SquareTerminal,
  Sun,
  Terminal,
  Trash2,
  Undo2,
  Unplug,
  Wrench,
  X,
} from "lucide";
const icons = {
  Zap,
  Palette,
  Keyboard,
  UserCircle,
  Cpu,
  Shapes,
  KeyRound,
  FlaskConical,
  Volume2,
  ImagePlus,
  Github,
  BarChart3,
  CheckCheck,
  BookMarked,
  Languages,
  ListEnd,
  Link2,
  CirclePlus,
  Activity,
  Archive,
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Circle,
  CircleCheck,
  CircleDot,
  CircleAlert,
  Clock3,
  CircleHelp,
  CodeXml,
  Command,
  Copy,
  CornerDownLeft,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  FileCode2,
  FileDiff,
  FileText,
  FilePenLine,
  Files,
  Folder,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  GitCommitHorizontal,
  GitCompareArrows,
  GitPullRequest,
  History,
  House,
  Layers2,
  ListChecks,
  ListTodo,
  LoaderCircle,
  Maximize2,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pencil,
  Pin,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings2,
  SlidersHorizontal,
  Square,
  SquareTerminal,
  Sun,
  Terminal,
  Trash2,
  Undo2,
  Unplug,
  Wrench,
  X,
};
const glyphs = new Map();
export function icon(name, size = 16) {
  const k = name + size;
  if (!glyphs.has(k)) {
    const s = createElement(icons[name] || Circle);
    s.classList.add(
      "lucide-" + name.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase(),
    );
    s.setAttribute("width", size);
    s.setAttribute("height", size);
    s.setAttribute("aria-hidden", "true");
    glyphs.set(k, s.outerHTML);
  }
  return glyphs.get(k);
}
export const $ = (s) => document.querySelector(s);
export const $$ = (s) => [...document.querySelectorAll(s)];
export const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export const call = (op, data = {}) => invoke("dispatch", { op, data });
export const providers = {
  codex: "Codex",
  claude: "Claude Code",
  opencode: "OpenCode",
  cursor: "Cursor Agent",
};
export function agentLogo(provider) {
  if (!Object.hasOwn(providers, provider)) return icon("SquareTerminal");
  return `<img class="agent-logo brand-${provider}" src="./brands/${provider}.svg" width="16" height="16" alt="">`;
}
export function logo(small = false) {
  const size = small ? 16 : 36;
  return `<svg class="eupalinos-mark" width="${size}" height="${size}" viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><use href="./eupalinos.svg#notehead"></use></svg>`;
}
export function button(action, glyph, label, attrs = "") {
  return `<button type="button" class="icon-button" data-action="${action}" title="${esc(t(label))}" aria-label="${esc(t(label))}" ${attrs}>${icon(glyph)}</button>`;
}
export function row(action, glyph, label, end = "", attrs = "") {
  return `<button type="button" class="menu-row" data-action="${action}" ${attrs}>${icon(glyph)}<span>${esc(["space", "create", "pick-path", "switch-root", "commit-file", "commit-files", "github-open", "artifact-open"].includes(action) && attrs ? label : t(label))}</span>${end}</button>`;
}
export function timeAgo(ts) {
  const minutes = Math.max(0, Math.floor((Date.now() / 1000 - ts) / 60));
  return minutes < 1
    ? "now"
    : minutes < 60
      ? `${minutes}m`
      : minutes < 1440
        ? `${Math.floor(minutes / 60)}h`
        : `${Math.floor(minutes / 1440)}d`;
}
export function toast(msg) {
  const notice = $("#toast");
  notice.textContent = t(String(msg));
  notice.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    notice.hidden = true;
  }, 5200);
}
export function modal(title, body, submit, label = "Save") {
  return formDialog(
    `<header><h2 id="dialog-title">${esc(t(title))}</h2>${button("dismiss", "X", "Close")}</header><div class="dialog-body">${body}</div>${submit ? `<p class="dialog-error" role="alert" hidden></p><footer><button type="button" data-action="dismiss">${t("Cancel")}</button><button class="primary" type="submit">${esc(t(label))}</button></footer>` : ""}`,
    submit,
  );
}
export function formDialog(content, submit) {
  const d = $("#dialog");
  if (d.open) d.close();
  d.setAttribute("aria-labelledby", "dialog-title");
  d.innerHTML = `<form>${content}</form>`;
  const form = d.querySelector("form");
  d.oncancel = (e) => {
    if (form.inert) e.preventDefault();
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector("[type=submit]");
    if (!submit || btn.disabled || form.inert) return;
    const problem = form.querySelector(".dialog-error");
    const values = Object.fromEntries(new FormData(form));
    problem.hidden = true;
    form.setAttribute("aria-busy", "true");
    form.inert = true;
    btn.disabled = true;
    try {
      await submit(values);
      if (d.open && form.isConnected) d.close();
    } catch (error) {
      if (d.open && form.isConnected) {
        problem.textContent = t(
          error instanceof Error ? error.message : String(error),
        );
        problem.hidden = false;
      } else toast(error);
    } finally {
      btn.disabled = false;
      form.inert = false;
      form.removeAttribute("aria-busy");
      if (!problem.hidden && form.isConnected) btn.focus();
    }
  };
  d.showModal();
  return d;
}
export function choices(map, chosen) {
  return Object.entries(map)
    .map(
      ([k, v]) =>
        `<option value="${esc(k)}" ${chosen === k ? "selected" : ""}>${esc(v)}</option>`,
    )
    .join("");
}
export const field = (label, name, value = "", extra = "") =>
  `<label>${esc(t(label))}<input name="${esc(name)}" value="${esc(value)}" ${extra}></label>`;
