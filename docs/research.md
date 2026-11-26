# Zephium、Terax 與 Conductor Pro 的桌面架構

研究日期為 2026-11-26。本機為 Apple Silicon M1 Pro、macOS 27.3。以下分別標示發行檔、安裝內容、上游實驗與本專案量測。原始碼連結固定到查核時的版本。

## 同一台 Mac 的磁碟數據

| 應用 | 本機版本 | arm64 DMG 資產大小 | 已安裝 .app 配置空間 | 其中 MacOS／Resources |
|---|---|---:|---:|---:|
| Zephium | 1.0.5 | 25,732,209 bytes（24.54 MiB） | 51.73 MiB | 46.03／5.69 MiB |
| Terax | 0.8.6 | 6,739,016 bytes（6.43 MiB） | 8.96 MiB | 8.10／0.86 MiB |
| Conductor | 0.101.1 | 未量測 | 540.13 MiB | 0.05／288.24 MiB |

DMG 數字來自相同版本的 GitHub release asset；安裝大小取自本機 `du -sk`，每單位為 1024 bytes。應用程式支援目錄、工作樹、外部 CLI、系統框架與記憶體各有獨立成本。這台 Mac 的 Conductor bundle 在 Frameworks 內包含 Electron Framework，在 Resources 也有約 288 MiB。因此整個安裝容量差距不能全歸給瀏覽器引擎。[Zephium 1.0.5 發行檔](https://github.com/zephium-browser/Zephium/releases/tag/v1.0.5) · [Terax 0.8.6 發行檔](https://github.com/crynta/terax-ai/releases/tag/v0.8.6)

## 如何共用一套程式

Tauri 在原生行程內處理視窗、作業系統操作與 IPC。Web 介面把有結構的請求送給 Rust。macOS 使用 WKWebView，Windows 使用 WebView2，Linux 使用 WebKitGTK。這讓發行檔可以省去一份 Chromium，也把引擎更新交給平台。跨平台可共用 Rust 業務邏輯與前端，但鍵盤、視窗、字型、PTY、檔案監看和權限仍須個別處理。Zephium 的正式下載列 macOS Apple Silicon 與 Windows；Terax 另有 Linux、Intel Mac 的發行檔。可編譯的抽象層和經過驗證的支援平台是兩種不同承諾。[Tauri WebView 版本](https://v2.tauri.app/reference/webview-versions/) · [Zephium README](https://github.com/zephium-browser/Zephium/blob/1c4846cec9a9a0ab40ed45113d69a3f3c244d279/README.md) · [Terax 發行檔](https://github.com/crynta/terax-ai/releases/tag/v0.8.6)

## Zephium 如何控制成本

- **分層與前端載入。** Cargo workspace 拆開 engine、store、agent runtime 和桌面整合；Svelte frame 負責介面，SQLite 保存本機資料。前端為瀏覽介面、工作區與延後載入模組分別設定 JS、CSS 預算。使用者尚未打開的大功能不必全部進入第一個畫面的啟動路徑。[Cargo workspace](https://github.com/zephium-browser/Zephium/blob/1c4846cec9a9a0ab40ed45113d69a3f3c244d279/Cargo.toml) · [前端依賴](https://github.com/zephium-browser/Zephium/blob/1c4846cec9a9a0ab40ed45113d69a3f3c244d279/frame/package.json) · [資產預算](https://github.com/zephium-browser/Zephium/blob/1c4846cec9a9a0ab40ed45113d69a3f3c244d279/frame/bundle-budgets.json)
- **控制活著的 WebView 數量。** 預設保留最近四個隱藏頁面。超過 24 個的壓力門檻時，提早檢查可回收頁面；應用層有 64 個 live views 的上限。回收前檢查表單、媒體及其他使用者狀態，交換條件是下次切回時可能重載。[View lifecycle](https://github.com/zephium-browser/Zephium/blob/1c4846cec9a9a0ab40ed45113d69a3f3c244d279/docs/security-model.md#L1039-L1061)
- **減少每個分頁重複持有的資料。** 在上游的十個常駐乾淨分頁實驗，將共用規則索引移出逐頁注入路徑後，測試結束時整組行程的中位 footprint 由 510.53 降到 459.47 MiB。兩組皆關閉分頁休眠。這說明即使只有數十 MiB 的安裝檔，十個實際頁面仍可能用到數百 MiB。[實驗條件與數據](https://github.com/zephium-browser/Zephium/blob/1c4846cec9a9a0ab40ed45113d69a3f3c244d279/docs/adblock-cosmetic-index.md#L79-L108)
- **縮小發行檔。** 使用以尺寸為目標的最佳化、thin LTO、單一 codegen unit、移除符號與 abort-on-panic。這會犧牲部分建置時間及除錯資訊；它對磁碟的效果比對單次 UI 延遲更直接。[Release profile](https://github.com/zephium-browser/Zephium/blob/1c4846cec9a9a0ab40ed45113d69a3f3c244d279/Cargo.toml#L83-L100)

## Terax 如何控制成本

- **本機安裝的 0.8.6。** Rust 和 portable-pty 管終端子行程，React 19 與 xterm.js 處理畫面。最多五個 renderer slots，忙碌或處於全螢幕 TUI 的終端會保留狀態；沒有 renderer 的分頁可暫存最多 1 MiB 原始輸出。這把終端「程式還在跑」與「畫面持續重繪」分開，也兼顧切回分頁的延遲。[Renderer pool](https://github.com/crynta/terax-ai/blob/1fdbc50e53b3ac53db3ba80057805a2d54258545/docs/architecture/terminal-renderer-pool.md) · [程式實作](https://github.com/crynta/terax-ai/blob/1fdbc50e53b3ac53db3ba80057805a2d54258545/src/modules/terminal/lib/rendererPool.ts)
- **控制啟動依賴。** Vite 把 AI provider SDK、編輯器及語言模組分成可延後載入的 chunks，刻意安排共用 helper，以免小功能間接拉入大型套件。Rust release 使用 fat LTO 和 size optimization。兩者降低的分別是啟動時要解析的 JS 與發行檔原生程式碼大小。[Vite 配置](https://github.com/crynta/terax-ai/blob/1fdbc50e53b3ac53db3ba80057805a2d54258545/vite.config.ts) · [Rust 配置](https://github.com/crynta/terax-ai/blob/1fdbc50e53b3ac53db3ba80057805a2d54258545/src-tauri/Cargo.toml)
- **較新的實作。** 在另一個固定 revision，終端改用 Ghostty WASM 模型與每視窗共用的 WebGPU canvas。該版按變動列上傳、合併背景 PTY 通知，並對資料佇列實施背壓。上游在 M4 測十個 20 Hz spinner，IPC 約由每秒 345 次降至 55 次；靜止且有焦點的終端約 0.24% CPU。獨立 WASM 配置量、整個視窗的 footprint、Windows/Linux 的表現需要各自量測。這些數字屬於新架構的上游實驗。[資源架構與量測方法](https://github.com/crynta/terax-ai/blob/952419f9e56523df4235a09915973859d559c6d3/docs/architecture/ghostty-resource-efficiency.md) · [PTY 佇列](https://github.com/crynta/terax-ai/blob/952419f9e56523df4235a09915973859d559c6d3/src-tauri/src/modules/pty/queue.rs)

## Conductor Pro 的取捨

| 做法 | 對這個專案的影響 |
|---|---|
| AppKit 或 SwiftUI 全原生 | 適合只做 Mac，可以免除 WebContent 行程。若未來支援其他桌面平台，需要再實作介面與互動。 |
| Rust、Tauri 2、系統 WebView | 本專案採用。單一 WebView 完成三欄佈局；工作區分頁共用畫面，PTY 與 Web UI 分開。可保留大部分介面與工作域模型，平台相容性仍要逐一驗證。 |
| Electron | 與目前本機的 Conductor 同樣可固定 Chromium 版本，複雜 Web 相容性較容易控制；隨包附帶引擎的安裝體積不符合這次優先順序。 |

本專案使用原生 DOM，將 xterm 與 Markdown 各自動態匯入。程式平時沒有常駐 Node 開發伺服器，也不內嵌模型或 AI SDK。只有使用者開啟終端、送出訊息、連線 SSH 時才啟動對應程序。終端輸出以固定 256 KiB ring 保存；未讀取時只通知 UI 一次，避免背景輸出塞滿 IPC。可見終端才建立 renderer。SQLite 儲存結構化資料，依聊天分頁載入訊息，每次最多 80 筆。Git diff、原始碼預覽都有大小上限。

取捨也有具體成本。WebKit 另有 WebContent、GPU 與 Networking 行程；CLI、自行啟動的 dev server、SSH 及 Git worktree 都有額外資源耗用。背景終端如果產生超過 ring 上限的輸出，回到該終端時早期的輸出會被淘汰。Git checkpoint 會把工作檔案內容寫入 Git 物件庫，專案愈大或二進位檔愈多，磁碟成長可能愈顯著。

介面以這台 Mac 的 Conductor 版本和官方展示畫面為對照，重作左側 workspace、中間 chat／diff、右側 files／changes／checks 與底部 terminal。SSH 專案重用系統 OpenSSH 的已驗證連線，在選定的遠端目錄執行檔案瀏覽與互動終端。[Conductor 官方畫面](https://www.conductor.build/) · [工作區流程](https://www.conductor.build/docs/concepts/workflow) · [Diff Viewer](https://www.conductor.build/docs/reference/diff-viewer) · [鍵盤操作](https://www.conductor.build/docs/reference/keyboard-shortcuts)
