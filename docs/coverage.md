# 功能範圍與驗證

對照版本為 macOS Conductor 0.101.1。這次交付的範圍是個人使用的本機開發流程，以及可重新開啟的 SSH 專案。

| 操作 | 實作方式 | 驗證證據 |
|---|---|---|
| 建立、切換、封存、還原工作區 | 原生目錄選擇器、Git worktree、獨立分支、SQLite，支援釘選、命名及分組 | 原生測試在分支與標籤選單選擇起點，驗證 agent 命名、同一 session 接續、封存移除 worktree 與還原。Git 測試另驗證同一工作區加入第二個 repo 及撞分支時回復資料庫。 |
| 並行 AI 聊天 | 每個 chat 有獨立 CLI 行程群組、會話 ID、事件解析與歷史紀錄 | 兩個 fixture CLI 同時運行，停止其中之一後另一個仍在運行。測試第二輪使用原會話 ID，重啟 app 後檢查對話。 |
| CLI 相容性 | Codex、Claude Code、OpenCode 和 Cursor 的結構化輸出 adapter；也可直接啟動互動 CLI | 四種事件格式有單元測試。自動化桌面驗收固定使用本機測試替身。各供應商版本、授權狀態與權限互動仍取決於使用者安裝的 CLI。 |
| 工作區 MCP 工具 | Codex、Claude Code、OpenCode 每輪本機聊天使用 app 內建的 stdio server，Cursor 由專案設定接入。Code 可啟動、查詢、截圖及停止 Run action，Plan 提供查詢。 | 原生聊天驗收比對回傳 PNG 與 checkout 檔案，檢查單一執行限制、取消後重用 port，以及 Plan 的直接呼叫拒絕。 |
| 程式碼檢閱 | 檔案清單、統一 diff、stage／unstage、commit、commit 歷史、行內留言、todo 和回饋草稿 | 測試讀取真實 Git 變更並加上行號留言，編輯 worktree 檔案，檢查衝突拒寫、原 checkout 保留。 |
| Checkpoint | turn 前存工作樹的 Git tree 和原本的 HEAD，可取回獨立副本 | 測試同時包含已 stage、未 stage 與未追蹤的檔案，核對快照建立後原 index 和復原副本內容。 |
| 終端與專案命令 | 真正的 PTY、大小調整、多分頁、整頁終端、setup 和 run command、工作區變數 | 原生 app 成功執行 shell 並收到 PTY 輸出，關閉後移除該 session。 |
| 連線 SSH 專案 | 持久保存顯示名、目的主機與絕對路徑，認證留給 OpenSSH。同一個 master connection 服務遠端檔案讀取和互動 shell | 在 loopback 啟動 OpenSSH 伺服器，用臨時金鑰、指定 known_hosts 和嚴格主機金鑰驗證。從 UI 建立 SSH 專案，展開遠端子資料夾、讀檔，對照 shell 的實際 cwd。再重啟 app，驗證只建立一個遠端終端。 |
| 系統資源 | 一個 WKWebView，動態載入 xterm 和 Markdown，只在目前本機工作樹啟用檔案監看 | 前端初始 bundle 有預算測試；正式 .app 取樣涵蓋 WebKit 輔助行程。詳細數值見效能報告。 |

## 0.2.0 的設定與互動

| 操作 | 已實作的行為 |
|---|---|
| 設定導覽 | 全視窗雙欄、依個人／代理與環境／儲存庫／更多分組。搜尋支援設定名稱與說明。個人設定包含 General、Account、Usage、Appearance、Keyboard shortcuts、Default models、Artifacts、Git。 |
| 儲存庫設定 | Environment、Git、Scripts、Actions、Misc 五個分頁；可指定環境檔、base、branch prefix、setup／archive 指令、run action 與並行模式，以及 owner 頭貼或資料夾圖示。環境檔在執行時載入。 |
| 首次導覽 | 語言與主題即時預覽、三欄操作介紹，以及可略過的 GitHub 設定；已完成的偏好寫入 SQLite。 |
| GitHub | 自動偵測 CLI，依已安裝、已連線和缺少 gh 顯示下一步。安裝及登入由使用者點選後交給 Terminal。讀取 GitHub 使用者、repo owner、open issues 和 PR。經使用者檢視檔案與目的地，可提交選定變更、推送分支並建立 PR。桌面測試使用本機 bare remote 與 gh fixture。 |
| 聊天 UX | 可設定傳送鍵、佇列、中斷後續聊、長貼文轉文字檔、圖片預覽、工具活動預設展開與原生通知。重新啟動後，待送佇列由使用者按「繼續傳送」。 |
| 權限與回報資料 | 完整磁碟取用權從 macOS 系統設定檢視；通知要求透過 Apple UserNotifications。CLI 未報告的費用或使用額度會顯示「—」。 |
| Artifacts | 可控制檢查面板是否列出本機 HTML 成品，點選在 Safari 開啟。與原版的內嵌發佈、留言服務有差異。 |

驗收使用獨立 app identifier、資料目錄、GitHub CLI 與 AI CLI 測試替身。GitHub fixture 的登入者與儲存庫擁有者不同。測試會檢查產生的 Homebrew／gh 指令、原生選單縮放、附件縮圖、送出鍵與後續訊息的執行順序；實際 OAuth 授權、系統通知權限由使用者在自己的帳號與 Mac 上決定。

## 與原版的差異

- 此版本交付 macOS Apple Silicon，可攜的 UI、資料模型與 Git 邏輯和 macOS／Unix 專用整合放在不同模組。Intel Mac、Windows、Linux 與最低部署版本都還需要各自的實機驗證。
- SSH 檔案樹和預覽可讀取遠端資料，原生聊天卡片服務本機工作區。在 SSH 專案執行遠端 AI 或修改遠端檔案時，可直接在該專案的 SSH 終端啟動相應工具。
- Checkpoint 會復原到獨立 worktree。原版 Conductor 的「原地回捲工作樹並刪除之後對話」、互動 Artifact 系統、跨工作區建立與封存 session 的 MCP 管理工具、其他 GitHub 寫入操作與 CI checks 同步，以及供應商專屬工具審批卡片仍有差距。
- 遠端主機使用 POSIX shell；密碼、MFA、跳板與企業 SSH 設定交給系統 OpenSSH。此輪實測覆蓋金鑰驗證及 loopback 重新連線。GitHub 身分由本機 gh 提供；多人共編、託管雲端與 Conductor 商業帳號層仍屬另一個範圍。
- 磁碟基準只計 .app，開發依賴、Git 物件庫、worktree、CLI 和使用者啟動的服務另計磁碟與記憶體成本。面板單次讀檔或 diff 顯示上限是 256 KiB，較長預覽每頁顯示 250 行。

## 重現測試

```sh
npm ci
npm test
npm run test:desktop
npm run package:mac
python3 scripts/measure-macos.py "release/NAC.app"
```

桌面驗收保留 `.context/last-qa-path` 指向本次 fixture。其 `first-pass`、`second-pass`、`result.json` 分別記錄首輪、重開本機聊天、重連 SSH 的斷言。驗收產生的 PNG 直接取自測試 app 自己的 WKWebView，可見內容為測試資料。

SSH 工作流參考 VS Code Remote SSH 的「選主機、開啟遠端資料夾、終端放在同一工作目錄」體驗。本版使用系統 OpenSSH 連線及 multiplexing，遠端不需要安裝 NAC 常駐服務。[VS Code Remote SSH](https://code.visualstudio.com/docs/remote/ssh) · [OpenSSH 連線設定](https://man.openbsd.org/ssh_config)
