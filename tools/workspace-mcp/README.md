# Conductor Pro 工作區工具

在 Conductor Pro 聊天中，agent 可以啟動目前工作區的 Run action、讀取日誌和結束狀態、擷取測試畫面，再停止程式。截圖會以 PNG 回傳給 agent，並儲存到該 checkout 的 `.context/screenshots/`。

## 在 Conductor Pro 聊天使用

桌面版在本機 Codex、Claude Code 和 OpenCode 聊天預設註冊 `conductor_pro`。同一個簽章過的 app 執行檔提供 MCP stdio 入口，使用者可沿用已安裝的 CLI 和權限設定。

1. 在 **Settings → Repositories → 儲存庫名稱 → Actions → Run action** 設定測試命令。以 Vite 為例，可填 `npm run dev -- --host 127.0.0.1 --port "$CONDUCTOR_PORT" --strictPort`。測試 macOS app 時，在前景執行 bundle 裡的程式，例如 `exec './build/Test App.app/Contents/MacOS/Test App'`。
2. 在工作區的 **Code** 聊天送出「啟動 Run action，等首頁載入後截圖給我，再停止程式。」
3. 截圖會傳回 agent，副本存在該 checkout 的 `.context/screenshots/`。Run action 會載入儲存庫設定的環境檔。單一執行模式在不同聊天、工作區與 **Start Dev** 之間共用同一把鎖。

桌面版以各輪聊天選定的 checkout 和 Code／Plan 模式開啟服務。Plan 只提供查詢工具。SSH 與互動式終端沿用各自的 CLI 設定。

### 在 Cursor 聊天使用

Cursor 透過專案的 `.cursor/mcp.json` 註冊。將以下項目合併到原有的 `mcpServers`。桌面程式會在每次啟動 Cursor 聊天時提供這四個環境變數，因此續聊和切換 Plan 時可以沿用同一份設定。[Cursor MCP 文件](https://cursor.com/docs/mcp)

```json
{
  "mcpServers": {
    "conductor_pro": {
      "command": "${env:CONDUCTOR_PRO_MCP_EXECUTABLE}",
      "args": [
        "--workspace-tools", "--desktop-chat",
        "${env:CONDUCTOR_PRO_MCP_DATABASE}",
        "${env:CONDUCTOR_PRO_MCP_ROOT}",
        "${env:CONDUCTOR_PRO_MCP_MODE}"
      ]
    }
  }
}
```

## Agent 可呼叫的工具

| 名稱 | 結果 |
| --- | --- |
| `workspace_info` | Checkout 絕對路徑、預覽 port、Run action 是否已設定及唯讀狀態。 |
| `start_run` | 啟動已設定的 Run action。同一連線重複呼叫會回傳正在執行的程序狀態。 |
| `read_run` | 回傳 idle、running 或 exited，以及 exit code、signal、最近 32 KiB 的 stdout／stderr 和已截去的位元組數。 |
| `capture_web_preview` | 用新的 WebKit view 載入工作區預覽 port 上的路徑。服務剛啟動時，最多等候 6 秒讓它開始接受連線。接受 `path`、`width`、`height`、`wait_ms`。回傳圖片和檔案路徑。 |
| `capture_run_window` | 擷取此次 Run action 行程群組最前方的可見原生視窗。需要 macOS 螢幕錄製權限。 |
| `stop_run` | 結束這條連線啟動的行程群組，回傳最後的日誌和狀態。關閉 MCP 連線時也會清理。 |

工具清單依工作區能力產生。Plan 模式提供 `workspace_info` 和 `read_run`。網頁預覽使用 `127.0.0.1` 上指定的 port 和獨立的瀏覽器資料，會限制導覽和子資源在預覽來源內。需要查看既有登入狀態、原生對話框或原程式視窗時，可使用原生視窗擷取。

## 獨立使用與其他 MCP client

需要單獨使用工具時，可從專案根目錄執行 `cargo build --release --locked --manifest-path tools/workspace-mcp/Cargo.toml --bins`。執行檔在 `tools/workspace-mcp/target/release/`。可將 `conductor-pro-tools` 註冊為一般 stdio server。以下使用 `mcpServers` 格式，將兩個路徑和 Run action 替換為實際值。

```json
{
  "mcpServers": {
    "conductor_pro": {
      "command": "/absolute/path/to/conductor-pro-tools",
      "args": ["--workspace", "/absolute/path/to/checkout", "--port", "4100", "--run-action", "npm run dev -- --host 127.0.0.1 --port 4100 --strictPort"]
    }
  }
}
```

`--read-only` 會將這個連線限制為唯讀工具。參數可由 `conductor-pro-tools --help` 查詢。Client 透過 `tools/list` 和 `tools/call` 探索和執行工具。截圖回應的 `content` 同時包含 checkout 相對路徑和 `image/png` 圖片。[MCP 工具規格](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)

## 驗證

```sh
cargo test --locked --manifest-path tools/workspace-mcp/Cargo.toml --test workflow
```

測試使用 Python 3 標準函式庫，在拋棄式工作區啟動真實 HTTP 測試程式，透過 stdio 驗證 PNG、路徑限制、日誌、退出碼和取消清理。三個 provider 的啟動參數、Plan 工具限制及 Run action 讀取也會以隔離的 CLI fixture 驗證。
