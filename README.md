# Eupalinos

<img src="src-tauri/icons/eupalinos.svg" alt="Eupalinos 的全音符標誌" width="96" height="96" />

以 Rust、Tauri 2 和 macOS 系統 WebKit 製作的本機開發工作區。每個本機工作區有獨立的 Git worktree，可以同時跑多個 CLI 聊天。SSH 專案從同一條已驗證連線提供遠端檔案樹和互動式終端。

## 開啟應用程式

直接下載公開 DMG，不需登入 GitHub。適用於 macOS 13 以上的 Apple Silicon 和 Intel Mac。開啟 DMG 後，把 App 拖進「應用程式」資料夾，再從 Finder 開啟。舊版以 NAC 名稱發行，升級時請先關閉舊 App，兩者共用同一份本機資料。安裝檔使用 ad-hoc 簽章，首次開啟時 macOS 可能會顯示安全性提示。[下載最新 DMG](https://github.com/Lani0516/Eupalinos/releases/latest/download/NAC-macOS-universal.dmg)

App 在啟動時及每四小時檢查更新，右下角顯示新版通知。按「更新內容」可查看該版變更與 contributors，按「更新並重開」會驗證簽章、安裝並重新開啟，也可以選「稍後」。**Settings → General → Updates** 可選通知、自動下載後於下次啟動套用，或僅手動檢查。舊版若仍連到已停用的 `nac-releases`，需先從這裡手動安裝一次含新更新來源的版本，之後即可在 App 內更新。

自行建置時，`npm run package:mac` 會在 `release/` 產生本機架構的 DMG、ZIP 與 App。可以在專案根目錄執行以下命令開啟。

```sh
open "release/Eupalinos.app"
```

- **本機專案**　在本機工作區按 **⌘N**，直接輸入任務，再按 **Create** 或平常送出訊息的快捷鍵。Eupalinos 先開啟聊天與獨立 worktree。留白的工作區名稱和分支名稱由獨立的輕量命名步驟決定。Eupalinos 驗證並切到分支後，再以聊天選定的模型開啟正式任務 session。Shift＋Enter 可換行。留白按 **Create** 會開啟空聊天，等第一則訊息再命名。點左上角的專案名稱可依名稱或路徑搜尋專案，也能從 **Add project** 加入本機儲存庫。切換專案時會保留任務草稿與手動填寫的名稱。頂端分支按鈕可以搜尋本機或遠端追蹤分支，也可以在 **Tags** 選標籤為起點。需要手動指定名稱時展開選單底部的 **Workspace options**。**加入專案** 可以開啟本機 Git 儲存庫、瀏覽目前 gh 帳號可存取的 GitHub 專案、貼上 HTTPS／SSH 儲存庫網址，或使用 **快速開始** 建立含初始提交的本機專案。近期專案可直接選取。點選 **My workspaces** 可收合或展開整份清單。右欄可看檔案、修改、diff 與 review 留言。**Settings → Repositories → 儲存庫名稱** 可設定建立 worktree 時的 setup command 和 **Start Dev** 執行的命令。
- **工作區的 Git 設定**　每個儲存庫的 Git 設定優先。未指定的項目依序讀取 `AGENTS.md`、`CONTRIBUTING.md`、`.github/CONTRIBUTING.md`、`README.md`，可辨識 `Branch prefix: team/`、`Base branch: develop`，以及分支說明中的 `feature/<slug>`、`fix/<description>` 這類格式。Agent 會依任務從專案指定的格式中選擇。專案未指定時採用 **Settings → Git** 設定的個人前綴，留空時由 agent 選擇 `feat/`、`fix/`、`chore/` 等類型。起點預設採用 Git 的儲存庫預設分支。自動命名遇到同名分支會加上 `-2`、`-3` 等序號。
- **CLI 聊天**：由 **＋** 建立 Codex、Claude Code、Cursor Agent 或 OpenCode 聊天。使用各 CLI 原有的帳號和模型設定。若 Finder 啟動後尋找不到 CLI，到 **Settings → Agents** 選取代理，用資料夾按鈕選擇執行檔，即可看到偵測結果。需要操作 CLI 自己的授權對話時，從底部 **＋ → Interactive agent CLI** 進入它的互動界面。
- **SSH 專案**：從歡迎畫面選 **Connect via SSH**，或在 **＋** 視窗左上角選 **Remote (SSH)**。點選 SSH 設定檔中的主機別名，或輸入 `user@host`。若 OpenSSH 要求確認主機金鑰、輸入密碼或多因子驗證，直接在視窗內的終端完成。連線後從遠端家目錄逐層點選，也可輸入絕對路徑，或用 **New folder…** 在目前位置建立子資料夾。確認位置和專案名稱後按 **Add project**，檔案樹與終端即開在所選目錄。重新開啟專案時會重用有效連線或重新連線。
- **SSH 設定**：預設讀取 OpenSSH 的設定，可使用既有 `Host`、`Port`、`IdentityFile` 和 `ProxyJump`。需要不同設定檔時，到 **Settings → Environment → OpenSSH configuration** 指定。遠端需可執行 POSIX shell 與基本 Unix 工具；Changes 面板另需 Git 和 repository 根目錄。遠端編輯和 AI CLI 可直接在遠端終端操作。
- **工作區管理**：可釘選、命名、分組、封存、還原，或加入第二個 repository。多 repo 工作區的每個 checkout 有自己的分支、chat 與 review。按 **⌘K** 可用專案名稱、分支、工作區或聊天名稱直接跳到對應的 checkout 和對話。新工作區預設放在 `~/Eupalinos/projects/<專案>-<短 ID>/<分支>-<短 ID>/`。首次設定或 **Settings → Environment → Workspace folder** 可選擇存放根目錄。側欄的小點表示有變更、未發佈的分支或未推送的提交，以本機最後取得的遠端資訊判斷。滑過工作區或用鍵盤聚焦時，小點會換成封存圖示。確認 **Archive workspace** 會停止這個工作區執行中的 agent 和終端，刪除本機 worktree 並捨棄未提交內容（包含新檔案和被忽略的本機檔案）。Git 分支、聊天與附件會保留，可從 Archive 還原。

點「我的工作區」標題或右側箭頭可收合清單，旁邊的「⋯」可加入專案或開啟封存清單。游標移到個別專案列，或用 Tab 聚焦，就能看到展開箭頭及「⋯」。右鍵可開啟專案或工作區選單，也可用 Shift＋F10。隱藏的專案可從側欄底部的「顯示隱藏專案」找回。沒有工作區記錄的專案可移除登錄，儲存庫會留在磁碟上。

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

建立工作區和追加訊息使用相同的輸入方式：貼上多張圖片會在游標位置插入附件標記，點標記或縮圖可預覽，移除後可用 ⌘Z 還原。＋也能選取圖片或 UTF-8 文字檔，每則最多八個檔案、每個最多 8 MiB。新工作區的附件會先保留在建立視窗，建立後才寫入該 worktree，並隨第一則訊息交給 agent。建立失敗時草稿和附件仍會保留。

**Usage** 和輸入框上方顯示 CLI 實際回報的資訊。用量頁可依代理查看輸入與輸出 token，破折號代表缺少回報值。新聊天可先看到已登入的方案和額度，收到對話用量後再顯示上下文與累計 token。**Agents** 可覆寫執行檔位置。

用量列的點陣顯示已用比例，旁邊列出上下文 token 數與容量。Codex 和 Claude Code 會透過目前工作區的 CLI 讀取訂閱方案與適用的額度週期。只回報每週額度的帳號只會看到七天用量。移到數值上可查看精確數量，點數值開啟本機用量明細，點「管理用量」則開啟供應商的帳號用量頁。
Codex 對話的累計用量來自 `exec --json`。若這個輸出缺少上下文或額度，Eupalinos 會從本機同一工作區、同一個 Codex session 的 `token_count` 紀錄補上最近回報的數值。

工作區自動命名會先確認 CLI 的登入方案。Codex 已登入付費 ChatGPT 方案且模型清單提供 `gpt-6-luna` 時，使用 Luna 的低推理強度與標準速度；否則檢查 Claude 訂閱並使用可用的 Haiku。兩者都有時優先用 Codex。無法確認訂閱、指定模型不可用或命名失敗時，用本機任務摘要命名，不呼叫其他模型。命名只接收最多 2,000 字元的任務摘要及命名規則，在暫存目錄中執行，不續用到正式聊天；正式任務的模型、強度、速度與續聊設定維持原選擇。

在 **設定 → 預設模型** 可將可用模型拖到上方、點選模型加入，或用方向按鈕更改順序。選取預設後可設定推理強度和速度。第一項會用於新聊天與新工作區。聊天輸入框的模型選單可切換同一代理的模型，下一則訊息會採用所選設定。清單留空時，Codex 與 Claude Code 會先顯示帳號建議的具體模型與可用強度。

拖曳時模型區塊會跟隨游標，原位留下虛線占位，插入位置以線條標示。Escape 可取消；聚焦模型後也可用 Option＋方向鍵排序。

模型選單及「預設模型」都能重新整理。Codex 透過 App Server 的 `model/list` 分頁取得模型 ID、可用推理強度、建議強度及服務層級。Eupalinos 會暫存查詢結果一分鐘；按「重新整理」會直接再查代理。Codex 可能沿用自己的短期快取。新模型或強度一旦出現在代理目錄，選單就會顯示。首次選取使用目錄建議的強度，速度從標準開始。[Codex App Server](https://learn.chatgpt.com/docs/app-server)

Codex 的速度選項來自目前帳號回報的模型清單。**Ultra** 是推理強度，**Ultrafast** 是速度，兩者可以分開選擇。依 2026 年 11 月的官方方案說明，Pro $200 的 Ultrafast 支援 GPT-6.2 Sol。Pro $500 另支援 GPT-6.2 Astra、GPT-6 Astra 與 GPT-6.1 Sol。[OpenAI 方案與模型說明](https://help.openai.com/en/articles/20001275-chatgpt-work-and-codex)

Claude Code 使用 Agent SDK `supportedModels()` 對應的初始化回應，讀取此登入環境開放的模型、具體版本及各自的 `supportedEffortLevels`。如果回應未指定建議強度，Eupalinos 先選該模型支援的 `medium`，其次為第一個可用強度。現有選取失效時會提示重新選擇。兩個代理均沿用現有登入方式。[Claude Agent SDK 模型資訊](https://code.claude.com/docs/en/agent-sdk/typescript#modelinfo)

Claude Code 的 Fast 能力也取自模型回應。使用 Fast 仍取決於帳號或組織權限。訂閱方案使用 Fast 會消耗額外點數。[Claude Code 推理強度](https://code.claude.com/docs/en/model-config) · [Fast 模式](https://code.claude.com/docs/en/fast-mode)

用量圓環可切換上下文與用量列，＋可加入附件。回合執行時，方形按鈕可停止回合，上箭頭會將訊息排到目前回合之後。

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

本機來源會複製到 Eupalinos 管理的 Git 儲存庫，新分支、worktree 和 checkpoint 都建立在副本。自動命名的聊天先取得固定 checkout 路徑，分支命名完成後，同一專案下會出現以分支命名、可直接在 Finder 開啟的連結。專案清單、聊天與設定存在 `~/Library/Application Support/dev.nac.desktop/workspace.sqlite3`。升級時，若新位置尚無資料庫，Eupalinos 會從舊版的 App 支援目錄複製資料庫；既有 checkout 沿用原路徑，可保留未提交的修改。請保留仍有 checkout 的舊目錄。升級前請先送出或另存草稿與排隊中的訊息，這些內容由舊版 WebView 在本機另外儲存。設定 `NAC_DATA_DIR` 可指定獨立的資料目錄，新工作區預設建立在該目錄的 `projects/` 下。

SSH 檔案在使用者展開或點選時讀取，OpenSSH 控制 socket 存於僅限目前使用者的暫存目錄。

## 建置與驗證

本次 release 在 Apple Silicon、macOS 27.3 實測，部署目標設在 macOS 13。開發需 Xcode Command Line Tools、Rust stable、Node.js 與 npm。系統提供 Git、SQLite 與 OpenSSH。Node 和 Cargo 用於建置；使用打包後的 app 時只需安裝自己要用的 AI CLI。

```sh
npm ci
npm run dev
```

修改完成後執行 `npm run preview`，會建置並開啟目前 workspace 的 **Eupalinos Preview**。各 workspace 使用獨立識別碼與 `.context/preview/data/`，首次只沿用外觀、模型及 CLI 路徑設定，聊天與工作區資料分開。預覽不會取代已安裝的 app；若仍有 agent 或終端程序開啟，會提示先結束這些程序再重開。Conductor 的本專案 Run action 也可使用同一條指令。

```sh
npm test
npm run fmt:check
npm run test:desktop
npm run package:mac
```

`test:desktop` 會建立隔離的 macOS 測試 app、拋棄式 Git repository、固定回應的 CLI 和僅監聽 loopback 的 SSH 伺服器。測試會操作真實 WKWebView 內的按鈕，截圖與執行結果寫進 `.context/`。`python3 tests/macos-update.py` 另外使用兩個測試版、一次性金鑰及本機下載站驗證更新模式、簽章檢查及離線重新開啟。

`npm run test:desktop -- --ui` 集中驗證原地貼上、附件的第一回合傳遞、預覽、復原、用量及模型拖曳，並重啟檢查草稿與順序是否保留。前端建置的依賴圖寫進 `.context/ui-metafile.json`；測試依實際啟動載入的檔案執行既有的 110 KiB 預算，附件編輯器保持延後載入。

### 發布 macOS 版本

DMG、更新套件、簽章與 `latest.json` 全部放在公開的 [Eupalinos Releases](https://github.com/Lani0516/Eupalinos/releases)。合併 PR 到 `main` 後，**Release macOS** 自動執行測試、建置 Apple Silicon／Intel 通用版、簽署更新套件，再建立 Release 草稿。四個檔案的大小與 SHA-256 均核對成功後才公開，最後驗證匿名下載。開啟 PR 本身不發版。

Release notes 由 GitHub 依上一個較低版本的正式 Release 自動產生，包含 **What's Changed**、每個 PR 的作者與連結、首次貢獻者及完整比較連結。筆記也會放進更新 manifest。流程直接使用本 repo 的 `GITHUB_TOKEN`；僅發版 job 有 `contents: write`，不再需要獨立 release repo 或 deploy key。沿用既有 `NAC_UPDATE_SIGNING_KEY` Actions secret、公鑰與下載檔名。

同版號重跑只會恢復對應 commit 的草稿；已公開的檔案不覆寫。較舊版本補跑不會取代較新版的 Latest，避免更新通知退回舊版。

發版版號以 `tauri.conf.json` 為系列起點。每個合併的 PR 增加一個 patch 版號，同一份合併重跑沿用相同版號。開始新的 minor 或 major 系列時，同步更新來源版號與 `nac-ci-base-v<起始版號>`。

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
