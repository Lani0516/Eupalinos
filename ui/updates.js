import { $, call, toast } from "./common.js";
import { L } from "./locale.js";

const interval = 4 * 60 * 60 * 1000;
let enabled = false;
let current = "";
let version = "";
let mode = "notify";
let phase = "idle";
let dismissed = "";
let visible = false;
let generation = 0;
let timer;

export function updateStatus() {
  const busy = ["checking", "downloading", "installing"].includes(phase);
  let message = current ? "Eupalinos " + current : "";
  if (!enabled)
    message = L(
      "Install Eupalinos in Applications to update.",
      "請先將 Eupalinos 拖入「應用程式」再更新。",
    );
  else if (phase === "checking")
    message = L("Checking for updates…", "正在檢查更新⋯");
  else if (phase === "current")
    message += L(" is up to date.", " 已是最新版本。");
  else if (phase === "available")
    message = L(
      "Eupalinos " + version + " is available.",
      "Eupalinos " + version + " 已發布。",
    );
  else if (phase === "downloading")
    message = L(
      "Downloading Eupalinos " + version + "…",
      "正在下載 Eupalinos " + version + "⋯",
    );
  else if (phase === "ready")
    message = L(
      "Eupalinos " + version + " is ready for your next launch.",
      "Eupalinos " + version + " 已下載，下次開啟時套用。",
    );
  else if (phase === "installing")
    message = L("Installing and restarting…", "正在安裝並重新開啟⋯");
  else if (phase === "error")
    message = L(
      "The update could not be completed. Try again.",
      "更新未完成，請再試一次。",
    );
  return { message, disabled: !enabled || busy };
}

export function paintUpdates() {
  const notice = $("#update-notice");
  notice.hidden = !visible;
  if (visible) {
    notice.querySelector("strong").textContent = updateStatus().message;
    notice.querySelector("[data-update-notes]").textContent = L(
      "What's new",
      "更新內容",
    );
    const install = notice.querySelector("[data-update-install]");
    install.textContent =
      phase === "ready"
        ? L("Restart now", "立即重開")
        : L("Update and restart", "更新並重開");
    install.disabled = phase !== "ready" && phase !== "available";
    notice.querySelector("[data-update-later]").textContent = L(
      "Later",
      "稍後",
    );
  }
  const check = $('[data-x="check-updates"]');
  if (check) {
    const { message, disabled } = updateStatus();
    check.disabled = disabled;
    check.closest(".pref-row").querySelector(".pref-copy p").textContent =
      message;
  }
}

export async function checkUpdates(manual = true) {
  if (!enabled) {
    if (manual) toast(updateStatus().message);
    return;
  }
  if (phase === "ready") {
    if (manual) {
      visible = true;
      paintUpdates();
    }
    return;
  }
  if (updateStatus().disabled || (!manual && mode === "manual")) return;
  const run = generation;
  phase = "checking";
  paintUpdates();
  try {
    const found = await call("update_check");
    if (run !== generation) return;
    version = found || "";
    visible = !!version && (manual || dismissed !== version);
    phase = version ? "available" : "current";
    if (version && mode === "auto") {
      phase = "downloading";
      visible = manual;
      paintUpdates();
      const staged = await call("update_prepare", { version });
      if (run !== generation) return;
      phase = staged ? "ready" : "idle";
      visible = staged && (manual || dismissed !== version);
    } else if (!version && manual) toast(updateStatus().message);
  } catch (error) {
    if (run !== generation) return;
    phase = "error";
    visible = false;
    if (manual) toast(updateStatus().message + " " + String(error));
  }
  paintUpdates();
}

async function install() {
  if (!["ready", "available"].includes(phase)) return;
  const staged = phase === "ready";
  phase = "installing";
  paintUpdates();
  try {
    await call(staged ? "update_restart" : "update_install", { version });
  } catch (error) {
    phase = "error";
    visible = false;
    paintUpdates();
    toast(updateStatus().message + " " + String(error));
  }
}

export function setUpdateMode(value) {
  mode = value || "notify";
  generation++;
  clearInterval(timer);
  dismissed = "";
  visible = false;
  phase = "idle";
  paintUpdates();
  if (enabled && mode !== "manual") {
    void checkUpdates(false);
    timer = setInterval(() => void checkUpdates(false), interval);
  }
}

export async function startUpdates(value) {
  const notice = $("#update-notice");
  notice.querySelector("[data-update-install]").onclick = install;
  notice.querySelector("[data-update-notes]").onclick = async () => {
    try {
      await call("update_release_notes", { version });
    } catch (error) {
      toast(String(error));
    }
  };
  notice.querySelector("[data-update-later]").onclick = () => {
    dismissed = version;
    visible = false;
    paintUpdates();
  };
  const result = await call("update_startup");
  enabled = result.enabled;
  current = result.version;
  if (result.restarting) return true;
  setUpdateMode(value);
  if (result.error)
    toast(
      L("Could not apply the downloaded update. ", "已下載的更新無法套用。") +
        result.error,
    );
  return false;
}
