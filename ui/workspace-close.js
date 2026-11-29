import { choiceField } from "./choice-field.js";
import { button, call, esc, formDialog, icon, modal, toast } from "./common.js";
import { L, t } from "./locale.js";

function syncText(r) {
  const details = [];
  if (r.changed)
    details.push(
      L(
        `${r.changed} changed or new files`,
        `${r.changed} 個已修改或新增的檔案`,
      ),
    );
  if (r.unpublished) details.push(L("Branch not published", "分支尚未推送"));
  else if (r.ahead)
    details.push(
      L(`${r.ahead} unpushed commits`, `${r.ahead} 個尚未推送的提交`),
    );
  if (r.ignored)
    details.push(
      L(
        `${r.ignored} ignored local entries`,
        `${r.ignored} 個被 Git 忽略的本機項目`,
      ),
    );
  return (
    details.join(" · ") ||
    L("No unpublished local work", "沒有待推送的本機工作")
  );
}
export async function openCloseWorkspace(space, repos, archive, published) {
  const state = await call("workspace_close_preview", { space: space.id });
  const roots = state.roots,
    dirty = roots.some((r) => r.changed || r.ignored);
  const available = roots.filter((r) => r.branch);
  const header = `<header><h2 id="dialog-title">${esc(L(`Close “${space.name}”?`, `關閉「${space.name}」？`))}</h2>${button("dismiss", "X", "Close")}</header>`;
  const d = formDialog(
    `${header}<div class="dialog-body close-workspace">
    ${roots.map((r) => `<div class="close-root">${icon("GitBranch", 16)}<div><strong>${esc(r.name)}</strong><code>${esc(r.branch || r.base)}</code><p>${esc(syncText(r))}</p></div></div>`).join("")}
    <p>${dirty ? L("Archive stops running agents and terminals, deletes this checkout and permanently discards uncommitted changes and local files. Your Git branch, chats and attachments are kept.", "封存會停止此工作區執行中的 agent 與終端，移除工作目錄，永久捨棄未提交的修改與本機檔案。Git 分支、聊天和附件會保留。") : L("Archive stops running agents and terminals and removes the local checkout. Your Git branch, chats and attachments are kept.", "封存會停止此工作區執行中的 agent 與終端，移除本機工作目錄，保留 Git 分支、聊天和附件。")}</p>
    </div><p class="dialog-error" role="alert" hidden></p><footer><button type="button" class="secondary pr-review" ${available.length ? "" : "disabled"}>${L("Create PR…", "建立 PR⋯")}</button><button type="submit" class="${dirty ? "destructive" : "primary"}">${t("Archive workspace")}</button></footer>`,
    async () => {
      try {
        await archive(space, state.token);
      } catch (e) {
        if (!String(e).includes("Reopen the close dialog")) throw e;
        await openCloseWorkspace(space, repos, archive, published);
        toast(
          L(
            "The checkout changed. Review its updated state.",
            "工作目錄已變更，請確認更新後的狀態。",
          ),
        );
      }
    },
  );
  const form = d.querySelector("form"),
    pr = form.querySelector(".pr-review");
  async function review(root) {
    const info = await call("github_pr_preview", { root: root.id });
    if (!d.open || !form.isConnected) return;
    showPr(space, root, info, repos, published);
  }
  pr.onclick = async () => {
    if (available.length > 1) {
      const choose = modal(
        L("Choose a repository for this PR", "選擇要建立 PR 的儲存庫"),
        `<label>${t("Repository")}${choiceField({ name: "root", label: t("Repository"), value: available[0].id, items: available.map((r) => [r.id, r.name + " · " + r.branch]) })}</label>`,
        async ({ root }) => {
          const selected = available.find((r) => r.id === root);
          const info = await call("github_pr_preview", { root });
          if (choose.open) showPr(space, selected, info, repos, published);
        },
        L("Review PR", "檢查 PR"),
      );
      return;
    }
    pr.disabled = true;
    try {
      await review(available[0]);
    } catch (e) {
      if (form.isConnected) {
        const problem = form.querySelector(".dialog-error");
        problem.textContent = String(e);
        problem.hidden = false;
      }
    } finally {
      pr.disabled = false;
    }
  };
}
function showPr(space, root, info, repos, published) {
  const field = `<div class="pr-target"><strong>${esc(info.slug)}</strong><code>${esc(info.branch)} → ${esc(info.target)}</code></div>
    <label>${L("PR title", "PR 標題")}<input name="title" value="${esc(info.title)}" required maxlength="200" autofocus></label>
    ${info.files.length ? `<fieldset class="pr-files"><legend>${L("Files to commit", "這次要提交的檔案")}</legend>${info.files.map((f) => `<label><input type="checkbox" name="include" value="${esc(f.path)}" ${f.status === "??" ? "" : "checked"}><code>${esc(f.status)}</code><span>${esc(f.path)}</span></label>`).join("")}</fieldset>` : ""}
    <label>${L("Description (optional)", "說明（選填）")}<textarea name="body" rows="2"></textarea></label>
    <p class="hint">${L("Selected working files will be committed using the PR title. This branch and its existing commits will be pushed to origin. The workspace stays open.", "勾選的工作檔案會以 PR 標題提交，分支和既有提交會推送到 origin。工作區會繼續開啟。")}</p>`;
  const d = modal(
    L("Create pull request", "建立 Pull Request"),
    field,
    async ({ title, body }) => {
      const paths = [...d.querySelectorAll("[name=include]:checked")].map(
        (b) => b.value,
      );
      const result = await call("github_create_pr", {
        root: root.id,
        slug: info.slug,
        branch: info.branch,
        target: info.target,
        token: info.token,
        paths,
        title,
        body,
      });
      published(space.id);
      const repo = repos.find((r) => r.id === root.id)?.repo;
      const done = modal(
        L("Pull request", "Pull Request"),
        `<p>${esc(info.slug)} #${result.number}</p><button type="button" class="compact open-created-pr">${icon("ExternalLink", 14)} ${L("Open on GitHub", "在 GitHub 開啟")}</button>`,
      );
      done.querySelector(".open-created-pr").onclick = () =>
        call("github_open", { repo, kind: "pr", number: result.number }).catch(
          toast,
        );
    },
    L("Push & create PR", "推送並建立 PR"),
  );
  const label = () => {
    d.querySelector("[type=submit]").textContent = d.querySelector(
      "[name=include]:checked",
    )
      ? L("Commit, push & create PR", "提交、推送並建立 PR")
      : L("Push & create PR", "推送並建立 PR");
  };
  d.querySelector("form").addEventListener("change", label);
  label();
}
