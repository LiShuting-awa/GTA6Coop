# GTA6Coop 啟動器（角色庫）

把「角色存檔管理 + 伺服器設定 + 一鍵啟動」包在一個視窗裡，給不想碰 ini 的朋友用。

```
雙擊  啟動啟動器.bat
```

或手動：

```powershell
node launcher\server.js            # 只開服務，自己用瀏覽器開 http://127.0.0.1:8765/
pwsh -File launcher\window.ps1     # 開成獨立視窗（Edge/Chrome app 模式），關窗即關
pwsh -File launcher\window.ps1 -Stop
```

---

## 它做什麼

### 角色庫（像 Minecraft 的角色管理）

每個「角色」是一個設定檔，記住：

- 角色名稱（清單上顯示）與 **遊戲內暱稱**
- 伺服器：host / port / 密碼
- 同步選項：走路動畫、載具、武器顯示；同步頻率（5–50 Hz）
- **該角色的存檔備份**（實測一份約 1.3 MB / 18 個檔案）

按鈕：

| 按鈕 | 作用 |
|---|---|
| 啟動（X）／啟動（S） | 套用設定 → 用 LARP 以 Xbox Series X／S 模式啟動遊戲 |
| 只套用設定 | 只把設定寫進 `mods\GTA6Coop.ini` 與 `GTA6Coop.servers`，不啟動 |
| 備份目前存檔 | 把目前使用中的存檔複製到這個角色的備份（遊戲必須完全關閉） |
| 還原此角色存檔 | 用這個角色的備份覆蓋目前存檔；**會先自動快照**目前的存檔（`before-restore-<時間>`），出錯可回溯 |
| 編輯／刪除 | 修改設定／刪除角色（含備份） |

> 存檔位置（本機實測）：`%USERPROFILE%\Desktop\larp\data\7952987A\saves\0009000000000001\<GUID>\`
> 啟動器會自動偵測最新的那個資料夾，不需要手動填。

### 伺服器狀態

右側會列出 `GTA6Coop.servers` 裡的每一台，並用 `INFO_REQ` 探測：**人數／上限／延遲／是否需要密碼／伺服器名稱**，
探測不會加入伺服器、也不會留下幽靈玩家。

### 遊戲日誌

直接看 `Desktop\larp\logs\play.log` 尾段，啟動失敗時不用另外開資料夾找。

---

## 資料放哪

全部在 `%LOCALAPPDATA%\GTA6Coop\launcher\`：

```
profiles.json            角色設定
saves\<角色id>\          該角色的存檔備份
saves\<角色id>\meta.json 備份時間 / 大小 / 檔案數
launcher.log             啟動器日誌
```

**不會**寫進 repo，也不會動到遊戲資料夾裡的存檔以外的地方。

---

## 安全設計

- 存檔還原前一定先建快照（`before-restore-<timestamp>`），誤按也能救回
- 備份／還原前會檢查遊戲是否在執行，執行中就拒絕
- 只綁 `127.0.0.1`，外部連不到

## 已知限制

- 啟動功能用 `bin\launch.ps1` 呼叫 LARP；尚未在真實遊戲流程驗證（會先套用設定再啟動）
- 只管理「目前使用中的那個存檔資料夾」；多個存檔槽位（不同 guid）要各自建一個角色
- 沒有雲端同步（要的話可以接 WebDAV／S3）

## API（想自己接也用得上）

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/state` | 路徑偵測、角色清單、存檔資訊、執行狀態 |
| GET | `/api/servers` | 探測伺服器清單 |
| GET | `/api/logs?lines=120` | 遊戲日誌尾段 |
| POST | `/api/profiles` | 建立／更新角色（帶 `id` = 更新） |
| POST | `/api/profiles/:id/apply` | 只寫入插件設定 |
| POST | `/api/profiles/:id/backup` | 備份目前存檔 |
| POST | `/api/profiles/:id/restore` | 還原存檔（自動快照） |
| POST | `/api/profiles/:id/delete` | 刪除角色與備份 |
| POST | `/api/launch` `{id, mode:"X"\|"S"}` | 啟動遊戲 |
| POST | `/api/stop` | 停止啟動器所啟動的遊戲 |
