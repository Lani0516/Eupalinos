# Eupalinos 工作區與輸入體驗

本次任務在 cancun 完成。因聊天、專案來源及工作區生命週期需要協調，啟用了 .agent-state/workspace-usability/AGENT_STATE.md。

專案、分支和模型可搜尋並用鍵盤操作。模型設定按聊天保存，輸入框包含品牌圖示、Fast、Ultra 外框、用量、附件、停止和追加。加入專案涵蓋本機、GitHub 清單、網址、快速開始和最近專案。

新工作區的預設位置是 ~/Eupalinos/projects。可在首次設定或 Environment 改根目錄。外部來源會建立受管理的 Git 副本。手動指定分支時使用分支資料夾，自動命名的工作區保留實體 checkout 路徑，另外建立分支名稱連結。既有資料使用儲存的 checkout 路徑。

驗證包含 19 個 Rust 測試、3 個 Node 測試、Clippy、格式、Git diff 空白檢查，以及隔離 WKWebView 三次啟動的 157＋3＋1 項檢查。GitHub 和 AI CLI 採用 fixtures，Git worktree、SSH、PTY 與畫面為實際操作。原生測試紀錄位於 .context/final-desktop.log。正式 App 已在 src-tauri/target/release/bundle/macos/Eupalinos.app 完成本機打包與簽章檢查。

Remaining tasks: None
