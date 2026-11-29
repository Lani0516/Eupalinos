# NAC — Not Another Conductor

<img src="src-tauri/icons/nac.svg" alt="NAC 的全音符標誌" width="96" height="96" />

以 Rust、Tauri 2 和 macOS 系統 WebKit 製作的本機開發工作區。每個本機工作區有獨立的 Git worktree，可以同時跑多個 CLI 聊天。SSH 專案從同一條已驗證連線提供遠端檔案樹和互動式終端。

## 開啟應用程式

在 macOS 13 以上開啟下載的 DMG，把 **NAC** 拖進旁邊的「應用程式」資料夾，再從 Finder 開啟 NAC。公開版適用於 Apple Silicon 和 Intel Mac，下載與更新皆可免登入 GitHub。v0.3.0 使用本機 ad-hoc 簽章，首次開啟網路下載的副本時，macOS 可能會攔下。[下載最新 DMG](https://github.com/Lani0516/nac-releases/releases/latest/download/NAC-macOS-universal.dmg)

**設定 → 一般 → 軟體更新** 預設為「只提醒」。NAC 會在啟動及每四小時檢查公開的正式版，發現新版時在視窗右下角提供「更新並重開」與「稍後」。選「自動更新」會預先下載，下次開啟時驗證、安裝並進入新版，也可按「立即重開」。切回「只提醒」或「手動更新」會取消排定的安裝。「手動更新」只會在點選 **NAC → 檢查更新** 或設定裡的按鈕時連線。

自行建置時，`npm run package:mac` 會在 `release/` 產生本機架構的 DMG、ZIP 與 App。可以在專案根目錄執行以下命令開啟。

```sh
open "release/NAC.app"
```

- **本機專案**　在本機工作區按 **⌘N**，直接輸入任務，再按 **Create** 或平常送出訊息的快捷鍵。NAC 先開啟聊天與獨立 worktree。留白的工作區名稱和分支名稱由選定的 agent 用第一則訊息決定。NAC 驗證並切到分支後，同一個 CLI session 接續執行任務。Shift＋Enter 可換行。留白按 **Create** 會開啟空聊天，等第一則訊息再命名。頂端分支按鈕可以搜尋本機或遠端追蹤分支，也可以在 **Tags** 選標籤為起點。需要手動指定名稱時展開選單底部的 **Workspace options**。第一次加入專案可從側欄 **My workspaces → ＋ → Local → Open a folder…** 選擇至少有一次 commit 的 Git 儲存庫。點選 **My workspaces** 可收合或展開整份清單。右欄可看檔案、修改、diff 與 review 留言。**Settings → Repositories → 儲存庫名稱** 可設定建立 worktree 時的 setup command 和 **Start Dev** 執行的命令。
- **工作區的 Git 設定**　每個儲存庫的 Git 設定優先。未指定的項目依序讀取 `AGENTS.md`、`CONTRIBUTING.md`、`.github/CONTRIBUTING.md`、`README.md`，可辨識 `Branch prefix: team/`、`Base branch: develop`，以及分支說明中的 `feature/<slug>`、`fix/<description>` 這類格式。Agent 會依任務從專案指定的格式中選擇。專案未指定時採用 **Settings → Git** 設定的個人前綴，留空時由 agent 選擇 `feat/`、`fix/`、`chore/` 等類型。起點預設採用 Git 的儲存庫預設分支。自動命名遇到同名分支會加上 `-2`、`-3` 等序號。
- **CLI 聊天**：由 **＋** 建立 Codex、Claude Code、Cursor Agent 或 OpenCode 聊天。使用各 CLI 原有的帳號和模型設定。若 Finder 啟動後尋找不到 CLI，到 **Settings → Agents** 選取代理，用資料夾按鈕選擇執行檔，即可看到偵測結果。需要操作 CLI 自己的授權對話時，從底部 **＋ → Interactive agent CLI** 進入它的互動界面。
- **SSH 專案**：從歡迎畫面選 **Connect via SSH**，或在 **＋** 視窗左上角選 **Remote (SSH)**。點選 SSH 設定檔中的主機別名，或輸入 `user@host`。若 OpenSSH 要求確認主機金鑰、輸入密碼或多因子驗證，直接在視窗內的終端完成。連線後從遠端家目錄逐層點選，也可輸入絕對路徑，或用 **New folder…** 在目前位置建立子資料夾。確認位置和專案名稱後按 **Add project**，檔案樹與終端即開在所選目錄。重新開啟專案時會重用有效連線或重新連線。
- **SSH 設定**：預設讀取 OpenSSH 的設定，可使用既有 `Host`、`Port`、`IdentityFile` 和 `ProxyJump`。需要不同設定檔時，到 **Settings → Environment → OpenSSH configuration** 指定。遠端需可執行 POSIX shell 與基本 Unix 工具；Changes 面板另需 Git 和 repository 根目錄。遠端編輯和 AI CLI 可直接在遠端終端操作。
- **工作區管理**：可釘選、命名、分組、封存、還原，或加入第二個 repository。多 repo 工作區的每個 checkout 有自己的分支、chat 與 review。新的本機 checkout 放在 `~/NAC/workspaces/<專案名稱>-<repo ID>/<workspace ID>/`。側欄的小點表示有變更、未發佈的分支或未推送的提交，以本機最後取得的遠端資訊判斷。滑過工作區或用鍵盤聚焦時，小點會換成封存圖示。確認 **Archive workspace** 會停止這個工作區執行中的 agent 和終端，刪除本機 worktree 並捨棄未提交內容（包含新檔案和被忽略的本機檔案）。Git 分支、聊天與附件會保留，可從 Archive 還原。

## 讓 agent 跑測試與截圖

本機 Codex、Claude Code 和 OpenCode 聊天會自動取得工作區的 MCP 工具。在 **Settings → Repositories → 儲存庫名稱 → Actions** 設好 **Run action** 後，可直接在 Code 聊天輸入「啟動測試程式，等首頁載入後截圖給我，再停止」。網頁測試服務要監聽 `127.0.0.1` 上的 `$CONDUCTOR_PORT`。Agent 能讀到執行日誌、退出碼和 PNG，截圖也會存到目前 checkout 的 `.context/screenshots/`。

Plan 聊天只提供工作區資訊與執行狀態。原生視窗截圖需要 macOS 螢幕錄製權限。Cursor 聊天可透過專案的 MCP 設定接入。[六個工具與 Cursor 設定](tools/workspace-mcp/README.md)

## 首次使用與設定

首次開啟可選擇跟隨系統、石板灰、暖灰或淺色主題，以及繁體中文、English 或系統語言。三欄導覽支援上一步和略過。完成後可在 **Account → First-run guide** 重看。

**⌘−、⌘＋、⌘0** 分別縮小、放大、還原整個視窗。縮放範圍為 70%～160%，重開會沿用上次選擇。預設正文為 15 px，終端使用 13 px。**⌘,** 進入設定，**⌘F** 可在設定頁搜尋控制項。設定變更即時儲存。

**設定 → 外觀 → 畫面轉場** 預設為「跟隨系統」。切換工作區、聊天或檢閱面板，以及開啟對話框時會播放短動畫。開啟 macOS 的「減少動態效果」，或在這裡選「關閉」，就會立即切換。

GitHub 連線沿用本機 `gh`。已登入時，裝置列顯示目前帳號的頭貼，儲存庫列則依各自 github.com origin 的 owner 顯示，涵蓋個人與組織。圖檔在本機快取七天。若缺少 `gh`，已安裝 Homebrew 的 Mac 可從導覽點選 **Install with Homebrew**；程式會在 Terminal 開啟固定的 `brew install gh` 指令。沒有 Homebrew 可前往官方下載頁。**Sign in with gh** 使用 `gh auth login --web`。完成後返回帳號頁，或按 **Refresh** 即可重新偵測。[GitHub CLI 登入](https://cli.github.com/manual/gh_auth_login) · [Homebrew gh](https://formulae.brew.sh/formula/gh)

**Git actions → Issues & PRs** 與檢查面板可列出已開啟的 issue、PR，點選項目後由瀏覽器開啟。在工作區的關閉視窗選 **Create PR…**，可以檢查 GitHub 儲存庫、目標分支、標題和將提交的檔案。新檔案預設由使用者勾選。確認後推送到 origin 並建立或開啟已有的 PR，工作區保持開啟。SSH 專案繼續透過 OpenSSH 使用遠端目錄與終端。

在 **General** 可指定 Enter 或 ⌘Enter 傳送、後續訊息排隊或中斷再繼續、完成音效與背景通知、手動排序，以及長文字貼上行為。輸入區支援貼上、拖放圖片和選取文字檔；超過 5,000 字元可自動轉為附件。超過三個附件時可展開完整清單，逐一檢查或移除。圖片和文字存在該 worktree 的 `.context/attachments/`，新附件目錄含 Git 忽略規則。Codex 另以 `--image` 接收圖片，其他 CLI 會取得工作區檔案參照。

**Usage** 和輸入框上方只顯示 CLI 實際回報的資訊。用量頁可依代理查看輸入與輸出 token，破折號代表缺少回報值。新聊天的輸入框會先留給草稿，有數據後才出現用量列。**Agents** 可覆寫執行檔位置，**Default models** 可為每個 CLI 單獨指定模型。

## 資料與操作

| 項目 | 行為 |
|---|---|
| 聊天 | 依 session ID 續聊，支援取消個別執行中的代理、Markdown、工具活動、草稿和較早訊息分頁。 |
| Git | 本機 refs 建立新 branch，比對 merge-base、working tree、staged 或單筆 commit，支援單檔 stage、unstage 與提交 staged 內容。 |
| Review | 可在 diff 的指定行留註記、列出 todo、標示完成，並將未解決回饋帶進 chat 草稿。 |
| 檔案 | 可搜尋及預覽本機檔案、編輯 UTF-8 文字檔。儲存前比對原文，避免覆蓋已在磁碟上變更的檔案。 |
| Checkpoint | 每個本機聊天 turn 前用獨立的 Git index 建立快照。可比對後在另外的 worktree 取回檔案，目前工作樹和後續對話可繼續使用。 |
| 終端 | 有真正的 PTY，支援互動輸入、ANSI、調整大小、多分頁與放大。每個 PTY 暫存最近 256 KiB，前端終端保留 1,500 行 scrollback。 |
| 外觀與快捷鍵 | 可調整配色、語言、縮放、動態效果、用量列與輸入框焦點外框，也可拖曳三欄寬度與終端高度。⌘K 搜尋、⌘N 建工作區、⌘T 開 chat、⌘R 執行／停止 action、⌘/ 開啟快捷鍵清單，可按功能名稱或按鍵搜尋。 |

NAC 的本機 workspace 建立在 `~/NAC/workspaces/<專案名稱>-<repo ID>/<workspace ID>/`。專案清單、聊天與設定存在 `~/Library/Application Support/dev.nac.desktop/workspace.sqlite3`。升級時，若新位置尚無資料庫，NAC 會從舊的 `dev.conductorpro.desktop` 目錄複製資料庫；既有 checkout 沿用原路徑，可保留未提交的修改。請保留仍有 checkout 的舊目錄。升級前請先送出或另存草稿與排隊中的訊息，這些內容由舊版 WebView 在本機另外儲存。設定 `NAC_DATA_DIR` 可指定獨立的資料目錄，其 workspace 會建立在該目錄的 `workspaces/` 下。

SSH 檔案在使用者展開或點選時讀取，OpenSSH 控制 socket 存於僅限目前使用者的暫存目錄。首次開啟不會匯入 Conductor 既有的資料。

## 建置與驗證

本次 release 在 Apple Silicon、macOS 27.3 實測，部署目標設在 macOS 13。開發需 Xcode Command Line Tools、Rust stable、Node.js 與 npm。系統提供 Git、SQLite 與 OpenSSH。Node 和 Cargo 用於建置；使用打包後的 app 時只需安裝自己要用的 AI CLI。

```sh
npm ci
npm run dev
```

```sh
npm test
npm run fmt:check
npm run test:desktop
npm run package:mac
```

`test:desktop` 會建立隔離的 macOS 測試 app、拋棄式 Git repository、固定回應的 CLI 和僅監聽 loopback 的 SSH 伺服器。測試會操作真實 WKWebView 內的按鈕，截圖與執行結果寫進 `.context/`。`python3 tests/macos-update.py` 另外使用兩個測試版、一次性金鑰及本機下載站驗證更新模式、簽章檢查及離線重新開啟。

### 發布 macOS 版本

合併 PR 到私人 `main` 後，GitHub Actions 的 **Release macOS** 會測試該次合併的程式碼，再用 GitHub 提供的 Mac 建置、簽署 Universal App。每個合併的 PR 增加一個 patch 版號，例如 `0.3.0 → 0.3.1`。同一份合併重跑會得到同一個版號。直接推送的普通 commit 會略過。

工作流程以 `tauri.conf.json` 的版號為系列起點，沿 `main` 的第一父系歷史計算私有標籤 `nac-ci-base-v<起始版號>` 之後合併的 PR 數。發版時將實際版號寫入 App、簽章和 `latest.json`。重試時可從 **Actions → Release macOS → Run workflow** 指定該 PR 的合併 SHA。開始新的 minor 或 major 系列時，同步調整來源版號及對應的起點標籤。

私人庫的 `NAC_UPDATE_SIGNING_KEY` 是用戶端公鑰對應的簽署金鑰。`NAC_RELEASE_DEPLOY_KEY` 只能推送至公開下載庫。私人工作流程從獨立的公開 checkout 建立暫存分支，傳送 DMG、更新包、簽章與清單。公開庫的 **Publish NAC** 驗證簽章、版本及四個附件的 SHA-256 後發布，接著移除暫存分支。補發較早版本時會保留較新的 Latest。[公開發行紀錄](https://github.com/Lani0516/nac-releases/releases)

本機建置使用 `npm ci` 和 `npm run release:mac`，可用 `NAC_RELEASE_VERSION` 指定打包版號。需安裝 `aarch64-apple-darwin`、`x86_64-apple-darwin` 兩個 Rust target，並備妥 `~/.tauri/nac.key` 與同名 `.pub`。私鑰請保留離線備份。

## 專案配置

```text
ui/              工作區介面、檔案檢閱、SSH 樹、終端與 Markdown renderer
src-tauri/src/   桌面程式、SQLite、Git、CLI、PTY、OpenSSH 與 FSEvents
scripts/         前端建置、macOS 打包、桌面驗收與效能量測
tests/           原生畫面驗收、隔離的 CLI/SSH fixtures 與體積預算
docs/            研究、可重現的效能數據與功能範圍
```

[Zephium 與 Terax 架構研究](docs/research.md) · [macOS 效能量測](docs/performance.md) · [功能範圍與驗證](docs/coverage.md)
