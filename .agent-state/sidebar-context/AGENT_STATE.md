# Eupalinos 側欄操作

本次工作延續已啟用狀態管理的 Eupalinos 專案。工作區為 cancun，狀態記錄在 .agent-state/sidebar-context/AGENT_STATE.md。

## 驗收

- 專案名稱、展開箭頭、「⋯」和「＋」共用列高亮。收合以現有動態效果偏好控制。
- 專案、工作區及清單標題有自己的右鍵選單。動作使用點選的專案或 checkout，既有設定與封存流程可直接開啟。
- 隱藏可復原。只有沒有工作區記錄的專案能解除登錄，保留磁碟上的儲存庫。

## 結果

Node 3 項、Rust 19 項與三次原生啟動共 180 項檢查通過。原生測試覆蓋列高亮、鍵盤選單、專案收合、隱藏還原、對未選取的工作區操作，以及移除後能重新加入磁碟上的儲存庫。測試紀錄在 .context/sidebar-desktop-final.log，截圖在 .context/sidebar-context-menus.png。

新版 App 已在 src-tauri/target/release/bundle/macos/Eupalinos.app 完成打包並通過本機簽章驗證。格式與 Clippy 檢查通過。

「我的工作區」標題列改為左側文字、右側選單及展開箭頭。加入專案移入既有選單。最新原生測試已走過標題列排列、焦點及選單檢查，完整回歸在後續 SSH 測項逾時。Node、Rust、格式及 App 簽章通過。證據為 .context/heading-desktop.log 和 .context/my-workspaces-heading.png。

PR #18 以 main 為目標，已整合 #16 的分支名稱顯示。PR head b46ab4b 通過原生桌面三次啟動共 180 項檢查，取代上一輪逾時結果。記錄在 .context/pr-desktop-retry.log。Conductor 手動連結回報暫無回應。

Remaining tasks: None
