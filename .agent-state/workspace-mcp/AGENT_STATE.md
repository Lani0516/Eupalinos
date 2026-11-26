# 桌面聊天的內建 MCP 工具

## 目標

在 los-angeles 以使用者指定的 gaborone 原始碼快照，將工作區 MCP 接到本機桌面聊天。交付可啟動的 macOS app，從聊天驗證啟動 Run action、讀取結果、截圖、停止及 Plan 模式。

## 目前狀態

本任務使用 `.agent-state/workspace-mcp/AGENT_STATE.md` 承接已啟用狀態管理的桌面專案。原桌面任務的根狀態檔隨快照保留。兩個 worktree 的 Git 基底為 `fcf31a9`，本次快照含 55 檔，清單位於 `.context/gaborone-snapshot.json`，SHA-256 為 `461f75b55ce25d75764cca09a4626585662bb177ead319e13f3808ff8a31b09b`。

桌面版已在同一支簽章執行檔提供 MCP 與 WebKit 截圖模式。Codex、Claude Code、OpenCode 自動註冊每輪綁定的工具。Cursor 沿用專案的 MCP 設定，可取得桌面傳入的工作區與模式。單一執行限制由終端和 agent 共用。

原生 QA 的三次啟動已通過。Code 聊天取得與 checkout 檔案一致的 720 × 400 PNG；Plan 只列出兩個唯讀工具，直接呼叫啟動與截圖都被拒絕。測試使用隔離的 CLI fixture；預覽頁使用 loopback TCPServer 以避免反向 DNS 影響驗收。證據在 `.context/last-qa-path` 指向的資料夾。

## 交付與驗證

正式 Apple Silicon 0.2.0 app 和 ZIP 位於 `release/`。ZIP SHA-256 為 `117b73078e000ced92373c1df2bedebaa25995d948b3213029e4f43bbdb7532b`。已核對壓縮檔完整性、解壓後執行檔和兩份 bundle 的 ad-hoc 簽章。以解壓後的執行檔實測 Codex MCP 呼叫，以及 Claude Code、OpenCode 搭配本機測試模型的完整截圖回傳。測試記錄在 `.context/release-*.log`。

三次原生 QA 啟動分別通過 39、2、1 項檢查，含聊天取消後釋放程序與 port。桌面 Rust 測試 10 項、工具 Rust 測試 2 項與 stdio 整合測試、前端 bundle 測試 2 項、格式檢查與工具 Clippy 均已通過。資料庫讀取涵蓋最後一個寫入連線已關閉的 WAL 資料庫，SQL 寫入由 query_only 限制。

原生視窗的螢幕錄製權限錯誤已驗證，跨 app 原生視窗取圖成功案例需授權 Mac。Cursor 的啟動設定有測試，此機未安裝 Cursor CLI。桌面內建與網頁截圖交付完成。
