import { choiceField } from "./choice-field.js";
import { $, button, call, esc, icon, modal, toast } from "./common.js";
import { L, t } from "./locale.js";
import { empty } from "./review.js";

const color = (l) =>
  l.startsWith("@@")
    ? "hunk"
    : l.startsWith("+")
      ? "add"
      : l.startsWith("-")
        ? "del"
        : "";
function lines(text, isDiff = false, readOnly = false, page = 0) {
  let line = 0,
    oldLine = 0;
  return text
    .split("\n")
    .slice(0, (page + 1) * 250)
    .map((l, i) => {
      let display = i + 1,
        side = "new";
      if (isDiff) {
        const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
        if (h) {
          oldLine = Number(h[1]);
          line = Number(h[2]);
          display = "";
        } else if (l.startsWith("+++") || l.startsWith("---")) display = "";
        else if (l.startsWith("+")) display = line++;
        else if (l.startsWith("-")) {
          display = oldLine++;
          side = "old";
        } else if (l.startsWith(" ")) {
          display = line++;
          oldLine++;
        } else display = "";
      }
      if (i < page * 250) return "";
      const control =
        display !== "" && !readOnly
          ? `<button class="num" title="Add review comment" data-action="comment" data-side="${side}" data-line="${display}">${display}</button>`
          : `<span class="num">${display}</span>`;
      return `<div class="code-line ${isDiff ? color(l) : ""}">${control}<span>${esc(l)}</span></div>`;
    })
    .join("");
}
export async function fileView(s, v, tokenValid) {
  const data =
    v.kind === "snapshot"
      ? await call("checkpoint_diff", { root: s.root.id, id: v.id })
      : await call(v.kind, {
          root: s.root.id,
          path: v.path,
          scope: v.scope || "branch",
          commit: v.commit,
        });
  if (!tokenValid()) return;
  const isRemote = v.kind.startsWith("remote_");
  const isDiff = !(v.kind === "file" || v.kind === "remote_file");
  let scopes = "";
  if (v.kind === "diff") {
    scopes = choiceField({
      id: "diff-scope",
      label: L("Diff scope", "差異範圍"),
      value: v.scope || "branch",
      items: [
        ["branch", t("Branch changes")],
        ["working", t("Working tree")],
        ["staged", t("Staged")],
        ...(v.commit ? [["commit", t("Selected commit")]] : []),
      ],
    });
  }
  const pages = Math.ceil((data.text || "").split("\n").length / 250);
  const page = Math.min(v.page || 0, Math.max(0, pages - 1));
  const paging =
    pages > 1
      ? `<span class="micro">${page + 1} / ${pages}</span>${button("page-prev", "ArrowLeft", "Previous page", page ? "" : "disabled")}${button("page-next", "ArrowRight", "Next page", page + 1 < pages ? "" : "disabled")}`
      : "";
  $("#view").innerHTML =
    `<div class="fhead">${button("chat", "ArrowLeft", "Return to chat")}<strong>${esc(v.path || "Checkpoint diff")}</strong><span class="spacer"></span>${paging}${scopes}${v.kind === "file" && !data.binary && !data.truncated ? button("edit-file", "Pencil", "Edit file") : ""}${v.path && !isRemote ? button("reveal", "ExternalLink", "Reveal file in Finder") : ""}</div>${data.binary ? empty("File", "Binary file") : data.text ? `<div class="file-code">${lines(data.text, isDiff, isRemote || v.kind === "snapshot", page)}</div>` : empty("FileDiff", "No changes in this view")}${data.truncated ? '<p class="hint">Preview limited to 256 KiB.</p>' : ""}`;
}

export async function editFile(root, path, current, onSave) {
  const file = await call("file", { root, path });
  if (!current()) return;
  if (file.truncated || file.binary)
    throw Error("This file cannot be edited in the preview");
  return modal(
    "Edit " + path,
    `<textarea class="editor" name="text" aria-label="File text" rows="17" spellcheck="false">${esc(file.text)}</textarea>`,
    async ({ text }) => {
      await call("save_file", { root, path, original: file.text, text });
      await onSave();
    },
    "Save file",
  );
}

export async function checkpoints(s, root) {
  const cps = await call("checkpoints", { root });
  if (s.root?.id !== root) return;
  modal(
    "Checkpoints",
    cps.length
      ? cps
          .map(
            (c) =>
              `<div class="home-row">${icon("History")}<span>${esc(new Date(c.created * 1000).toLocaleString())}<small>${esc(s.chats.find((x) => x.id === c.chat)?.name || "Chat")}</small></span><span class="spacer"></span><button class="compact" data-action="snapshot" data-id="${esc(c.id)}">Diff</button><button class="compact" data-action="recover" data-id="${esc(c.id)}">${L("Recover", "復原副本")}</button></div>`,
          )
          .join("")
      : `<p class="hint">${L("A snapshot is saved before each chat turn.", "每次聊天回合前都會建立工作樹快照。")}</p>`,
  );
}

export function recoverCheckpoint(root, id) {
  return modal(
    "Recover checkpoint",
    `<p>${L("Open a separate worktree containing the files saved at this checkpoint.", "另開工作樹，取回此檢查點儲存的檔案。")}</p>`,
    async () => {
      const p = await call("checkpoint_recover", { root, id });
      toast("Recovered to " + p);
    },
    "Recover copy",
  );
}
