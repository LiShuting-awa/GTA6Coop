# GTA6Coop Relay — 遠端 Windows 部署包

把一台 Windows 變成 GTA6Coop 中繼伺服器，朋友透過 **Radmin VPN** 連進來。
不需要雲主機、不需要在路由器開 Port Forwarding。

---

## 一、在伺服器那台電腦（一次性）

1. 把 `GTA6CoopRelay-win.zip` 複製過去、解壓到任意位置（例如 `D:\GTA6CoopRelay`）
2. **以系統管理員身分**開 PowerShell，切到解壓後的資料夾，執行：

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-relay.ps1 -OpenFirewall -CreateTask -Start
   ```

   想先看它會做什麼：加 `-DryRun`。

   參數：

   | 參數 | 作用 |
   |---|---|
   | `-Port 24888` | UDP 埠（預設 24888） |
   | `-Name "阿明的伺服器"` | 面板與遊戲內清單顯示的名稱 |
   | `-MaxPlayers 16` | 人數上限（v2 建議 ≤ 17） |
   | `-OpenFirewall` | 放行 UDP 埠（需要管理員） |
   | `-CreateTask` | 登入時自動啟動 |
   | `-Start` | 安裝完立刻啟動 |
   | `-Uninstall` | 移除 relay、排程與防火牆規則 |

3. 安裝腳本最後會印出**朋友要填的位址**（Radmin VPN 的 `26.x.x.x:24888`）。

## 二、朋友端（每人一次）

1. 安裝 [Radmin VPN](https://www.radmin-vpn.com/)，加入**你的 Radmin 網路**（同一組名稱與密碼）
2. 在 GTA6Coop 的 `mods\GTA6Coop.servers` 加一行：

   ```text
   阿明的伺服器 | 26.x.x.x:24888 |
   ```

   （有密碼就填第三欄）
3. 進遊戲按 **F7**，看到這台就按 Enter

## 三、驗證

在**另一台**電腦（或朋友端）執行：

```powershell
powershell -ExecutionPolicy Bypass -File .\check-server.ps1 -Server 26.x.x.x -Port 24888
```

會做一次 HELLO / WELCOME / BYE，印出延遲、人數、是否需要密碼。

## 四、管理

| 動作 | 方法 |
|---|---|
| 看日誌 | `relay.log`（在同一個資料夾） |
| 停止 | 雙擊 `stop-relay.bat`，或 `Get-Process node` 找 relay |
| 啟動 | 雙擊 `start-relay.bat` |
| 看面板 | 在那台電腦開 <http://127.0.0.1:8080/>（只綁本機） |
| 遠端看面板 | `tools\server-window.ps1 -RemoteServer 127.0.0.1` + SSH 通道，或直接用 Radmin 桌面連過去 |
| 移除 | `install-relay.ps1 -Uninstall` |

## 五、常見問題

| 症狀 | 原因與處理 |
|---|---|
| 朋友 F7 看不到伺服器 | ① 沒加同一個 Radmin 網路 ② 防火牆沒放行 UDP 24888 ③ `relay.log` 沒出現「監聽」 |
| 看得到但連不上 | 位址用到區網 IP（192.168.x.x），朋友要填 **Radmin IP（26.x.x.x）** |
| 面板打不開 | 面板只綁 `127.0.0.1`，要在那台電腦開，或用遠端桌面 |
| 玩一段時間才斷 | 檢查 `relay.log` 有沒有 `stale`／`invalid`；`--timeout-ms` 預設 6000 不要改 |

## 六、安全提醒

- Radmin VPN 是你的虛擬區網，**只有加入同一個網路的人才連得到**，比直接開對外埠安全
- 面板是純 HTTP 且只綁本機，不要改成 `--bind 0.0.0.0`
- 這台電腦不要同時跑 HFS 之類的檔案服務並開放到公網；要分享檔案建議用 GitHub Release

## 七、公網連線（IPv6）

這台電腦有公網 IPv6 的話，朋友不必裝 Radmin VPN 也能連（**對方也要有 IPv6**）。

1. 查 IPv6：安裝腳本會列出來，或在那台電腦開 `ipconfig`，找不是 `fe80::` 開頭的那個
2. 朋友端填位址時**一定要方括號**：

   ```text
   阿明的伺服器 | [2408:xxxx:xxxx::1]:24888 |
   ```

3. relay 從 v1.2.0 起預設 **dual-stack**，同時收 IPv4 與 IPv6，不需要額外參數
4. IPv6 前綴可能因重開機/ISP 變動 → 建議用支援 **AAAA** 記錄的 DDNS（DuckDNS、Cloudflare）
5. 朋友沒有 IPv6（部分第四台/舊路由器）→ 用 Radmin VPN 那條路