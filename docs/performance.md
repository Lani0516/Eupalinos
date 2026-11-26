# macOS 實測

## 0.2.0 正式版

在同一台 M1 Pro、32 GiB、macOS 27.3 上量測。每個情境重新啟動三次，每輪取六個整組行程樣本；GitHub CLI 以未登入的本機測試替身提供。首頁已完成首次導覽，聊天情境有 Git 差異和已儲存的 CLI 用量。暖快取與系統輔助行程的波動仍會影響數字。

| 項目 | 實測 |
|---|---:|
| Apple Silicon .app 配置空間 | 4,788 KiB（4.68 MiB） |
| ZIP | 2,398,664 bytes（2.29 MiB） |
| 首頁／聊天工作區，LaunchServices 到 UI ready 中位數 | 808／708 ms |
| 首頁／聊天工作區，整組行程 footprint 中位數 | 81.95／90.12 MiB |
| 初始 JavaScript，未壓縮 | 85,182 bytes |

設定與首次導覽共用延後載入的前端模組。頭貼存於本機快取。這批數字沒有執行中的模型、開發伺服器或登入授權流程。[0.2.0 原始量測](benchmarks/macos-arm64-0.2.0.json)

## 0.1.0 基準

Apple M1 Pro、32 GiB RAM、macOS 27.3，2026-11-26。量測對象為 0.1.0 的 arm64 release bundle，透過 LaunchServices 開啟。套件採本機 ad-hoc 簽章，通過 `codesign --verify --deep --strict`。ZIP 完整性另以 `unzip -tq` 驗證。

## 磁碟與啟動

| 項目 | 實測值 |
|---|---:|
| .app 配置空間，`du -sk` | 4,708 KiB（4.60 MiB） |
| ZIP | 2,343,635 bytes（2.24 MiB） |
| 初始 JS，未壓縮 | 56,681 bytes（55.35 KiB） |
| 延後載入的 Markdown JS | 73,701 bytes |
| 延後載入的終端 JS | 347,119 bytes |

| 三次獨立啟動 | 空首頁 | 重開有對話與 Git 修改的本機工作區 |
|---|---:|---:|
| 從開始呼叫 LaunchServices 到觀察到 UI ready，中位數 | 637 ms | 646 ms |
| Rust main 到資料載入與兩次 animation frame，中位數 | 519 ms | 565 ms |
| 每次六筆整組行程 footprint 的中位數，再取三次中位數 | 94.92 MiB | 122.96 MiB |
| 六秒視窗內，全部三次所觀察到的最大值 | 156.55 MiB | 130.87 MiB |

空首頁三次的記憶體中位數依序為 126.26、93.93、94.92 MiB；聊天工作區為 122.96、124.56、100.69 MiB。差異包含 WebKit、GPU 與短命系統服務。以空首頁第三次的最後一筆來看，Rust 主程式約 31.78 MiB，WebContent 約 34.22 MiB；只看主程式會漏算大半成本。

## 量測方法

每次啟動使用新的 SQLite 資料目錄；聊天情境從本機桌面驗收 fixture 複製資料庫並恢復指定聊天。依目標執行檔的 PID 查詢 macOS resource coalition，再以 `proc_pid_rusage` 讀取各成員的 `ri_phys_footprint` 並加總。量測要求 WebContent 出現在該組行程，並計入當次存在的 GPU、Networking 和其他輔助服務。

兩個情境各做三次程序冷啟動，作業系統檔案快取延續。單次啟動後每秒取樣，共六次；這是短時觀測，無法反映整日使用、超大 repo、持續輸出終端、模型推理或多個 dev server 的尖峰。完整參考數據附每輪最後一次的各程序明細。[原始數據](benchmarks/macos-arm64.json)

```sh
npm ci
npm run package:mac
python3 scripts/measure-macos.py "release/Conductor Pro.app" --runs 3 --seconds 6

npm run test:desktop
python3 scripts/measure-macos.py "release/Conductor Pro.app" --runs 3 --seconds 6 \
  --fixture "$(cat .context/last-qa-path)"
```

## 實作過程中抓到的成本

第一次空殼打包為 **20.07 MiB**。Mach-O 的 `__TEXT,__const` 約 17.2 MB，當時用的執行時 PNG 實際有 2048×2048 像素，單份 RGBA 解碼後佔 16 MiB。保留 Finder 的多尺寸 ICNS，另給 Tauri 64×64 的執行時圖示後，連完整 UI、SQLite、PTY 和 SSH 功能一起打包是 **4.60 MiB**。這個差異可以從實際二進位區段與 bundle 量到。前端另設 110 KiB 的初始 JS 測試預算，避免日後把終端套件帶進首頁。

較小的 app 主要反映系統共用 WebKit、精簡發行檔與按需載入。原版 Conductor、Terax 和 Zephium 的磁碟數據來自本機安裝；三者的當前互動內容、行程數及工作負載不同，本報告沒有將其 RAM 或啟動速度除以 Conductor Pro 的數值作倍率比較。[架構與版本比較](research.md)
