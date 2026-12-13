# 把 GTA6Coop 中繼伺服器搬上雲端

這份文件從「買一台雲主機」講到「朋友成功連線」，每一步都是可複製的命令。

---

## 0. 先搞懂架構（1 分鐘）

```
你的電腦                          雲主機                       朋友的電腦
┌──────────────┐            ┌────────────────┐          ┌──────────────┐
│ 遊戲 + 插件   │   UDP      │  中繼伺服器     │   UDP    │ 遊戲 + 插件   │
│ GTA6Coop.asi │ ─────────► │ server/index.js│ ◄──────── │ GTA6Coop.asi │
└──────────────┘  24888     └────────────────┘  24888   └──────────────┘
```

- 雲主機只做一件事：**把每個人的位置轉發給其他人**。它不跑遊戲、不存任何遊戲資料。
- 所以規格需求極低（見下表），貴的不是 CPU 而是「離你近的機房」。
- 協定是 **UDP**，所以雲廠商防火牆要放行 **UDP**（不是 TCP，這是最常見的踩雷點）。

### 資源需求實測估算

| 項目 | 需求 |
|---|---|
| CPU | 1 核（8 人時 CPU 佔用 < 3%） |
| 記憶體 | 512 MB 就夠（實測 RSS 約 40–60 MB） |
| 硬碟 | 1 GB（程式只有 300 KB） |
| 流量 | 8 人時約 **下行 70 KB/s、上行 6 KB/s**（每月 < 200 GB，幾乎所有方案都夠） |
| 連接埠 | 一個 UDP（預設 24888） |

> 一句話：**最便宜的 1 核 512MB 方案就行**，把預算花在「機房地區」上。

---

## 1. 選機器：地區比規格重要

| 你和朋友在哪 | 建議機房 | 說明 |
|---|---|---|
| 台灣 / 香港 | **香港、東京、新加坡** | 台灣玩家到香港約 10–30 ms、東京約 30–50 ms |
| 中國大陸（含港澳） | 香港（免備案） | 大陸境內機房要備案，且 UDP 對外可能受限 |
| 歐美朋友 | 各自就近，或選中間點 | 超過 150 ms 就會明顯頓 |

常見選擇：Vultr / DigitalOcean / Linode / Hetzner / Oracle 免費方案 / 阿里雲輕量（香港）/ 騰訊雲輕量（香港）。
**系統選 Ubuntu 22.04 或 24.04 LTS**（本專案的安裝腳本針對它寫的）。

---

## 2. 部署（5 步，約 5 分鐘）

### 步驟 1：開機器，記下公網 IP

建立執行個體後你會拿到一個 IP，例如 `43.198.x.x`。

### 步驟 2：在雲廠商「安全組 / 防火牆」放行 UDP 24888 ⚠️ 最容易漏

| 廠商 | 位置 | 要做的事 |
|---|---|---|
| 阿里雲 / 騰訊雲 | 輕量伺服器 → 防火牆 | 新增規則：**UDP**、連接埠 `24888`、來源 `0.0.0.0/0` |
| AWS | EC2 → Security Groups | Inbound：Custom **UDP** `24888` from `0.0.0.0/0` |
| Oracle Cloud | VCN → Security List | Ingress：**UDP** `24888`、來源 `0.0.0.0/0`；**另外**要開機器內部 iptables（見步驟 5 備註） |
| Vultr / DO / Hetzner | 通常預設全開 | 仍請確認沒有 Cloud Firewall 規則擋住 |

### 步驟 3：把專案傳上伺服器

在**你自己的 Windows** 上開 PowerShell（`<專案上層>\` 底下）：

```powershell
# 只傳 server 與 deploy 兩個資料夾就夠（約 350 KB）
scp -r .\GTA6Coop\server root@43.198.x.x:/root/gta6coop-src/
scp -r .\GTA6Coop\deploy root@43.198.x.x:/root/gta6coop-src/
```

> 沒有 scp？用 WinSCP / FinalShell / 雲廠商網頁的「上傳檔案」都可以。
> 只要最後伺服器上看到 `/root/gta6coop-src/server/index.js` 與 `/root/gta6coop-src/deploy/install-linux.sh` 即可。

### 步驟 4：一鍵安裝

SSH 登入伺服器（`ssh root@43.198.x.x`），然後：

```bash
cd /root/gta6coop-src
sudo bash deploy/install-linux.sh --password 換成你的密碼
```

它會自動：檢查/安裝 Node.js 18+ → 建立服務使用者 → 部署到 `/opt/gta6coop` → 寫設定檔 → 裝 systemd 服務並啟動 → （有 ufw 就）放行 UDP。

看到這個就成功了：

```
[OK] 服務已啟動（開機自動啟動）
[OK] ================ 部署完成 ================
  監聽            : UDP 0.0.0.0:24888
  對外 IP（推測） : 43.198.x.x
```

### 步驟 5：驗證（兩個方向都要通）

**伺服器端：**

```bash
sudo systemctl status gta6coop          # 應該是 active (running)
sudo journalctl -u gta6coop -n 20      # 應該看到「中繼伺服器 v2 已啟動 udp 0.0.0.0:24888」
sudo ss -ulnp | grep 24888             # 確認 UDP 有在聽
```

**你自己的 Windows 端**（不需要開遊戲，先確認路能通）：

```powershell
cd "<專案根>"
pwsh -ExecutionPolicy Bypass -File .\tools\check-server.ps1 -Server 43.198.x.x -Port 24888 -Password 你的密碼
```

看到 `伺服器有回應！` + 延遲數字 + `可以進遊戲了！` 就代表整條路打通了。

> **Oracle Cloud 特別注意**：它除了安全組，機器內部還有 iptables 規則。
> 若 `ss` 看得到在聽但外面連不上，執行：
> ```bash
> sudo iptables -I INPUT -p udp --dport 24888 -j ACCEPT
> sudo netfilter-persistent save   # Ubuntu + iptables-persistent
> ```

---

## 3. 朋友怎麼連

### 方式 A（推薦）：發一鍵包，朋友雙擊就好

在**你的電腦**上執行：

```powershell
cd "<專案根>"
pwsh -ExecutionPolicy Bypass -File .\scripts\pack-client.ps1 -Server 43.198.x.x -Port 24888 -Password 你的密碼
```

會產生 `dist\GTA6Coop-Client-43.198.x.x.zip`（約 525 KB，已把伺服器位址寫死進去）。
把它丟給朋友（Discord / LINE / 雲端硬碟都行），朋友：

1. 解壓
2. 雙擊 **【安裝到LARP.bat】** ← 自動找到桌面上的 `larp` 資料夾並裝好
3. 雙擊 **【檢查伺服器.bat】** ← 先確認連得上（可跳過）
4. 用 LARP 的啟動 cmd 開遊戲

### 方式 B：朋友已經裝過插件，只要改一行

編輯 `C:\Users\<他>\Desktop\larp\mods\GTA6Coop.ini`：

```ini
[server]
host = 43.198.x.x
port = 24888
password = 你的密碼
```

存檔 → 遊戲內按 **F6** 重連（不用重開遊戲）。

### 朋友需要先具備什麼

| 必要條件 | 說明 |
|---|---|
| 能用 LARP 進入遊戲世界 | 沒有 LARP / 沒有遊戲本體，這個包幫不了他 |
| 遊戲是 **Xbox Series v1.0.2.1** | 插件會檢查 `game_scarlett_master.exe` 的 PE timestamp `0x6AF783D4`，版本不符會拒絕運作 |
| 能對外連 UDP | 少數公司/校園網路會擋 UDP；連不上就換手機熱點測 |

---

## 4. 日常維運

| 想做的事 | 命令（在伺服器上） |
|---|---|
| 看即時日誌（誰加入/離開） | `sudo journalctl -u gta6coop -f` |
| 改人數上限 / 連接埠 | `sudo nano /etc/gta6coop/gta6coop.env` → `sudo systemctl restart gta6coop` |
| 改密碼 | 同上，把 `EXTRA_ARGS=--password 新密碼` |
| 臨時停機 | `sudo systemctl stop gta6coop` |
| 更新伺服器程式 | 重新 scp `server/` 後重跑 `sudo bash deploy/install-linux.sh`（設定檔會保留） |
| 完全移除 | `sudo bash deploy/install-linux.sh --uninstall` |

**更新時朋友不用做任何事**：插件在 8 秒內收不到快照會自動重新握手，伺服器重啟後會自己連回來。

日誌長這樣：

```
10:12:43 [+] 加入 playerId=1 name="小明" addr=1.2.3.4:65477 players=1/8
10:13:02 [+] 加入 playerId=2 name="阿華" addr=5.6.7.8:51234 players=2/8
10:15:44 [-] 離開 playerId=2 name="阿華" addr=5.6.7.8:51234 reason=bye players=1/8
```

---

## 5. 給朋友用的「伺服器開啟中？」快速判斷

朋友連不上時，讓他依序檢查：

1. **跑 `檢查伺服器.bat`** → 有沒有回應？不看得到「密碼錯誤 / 伺服器滿了」這種明確原因？
2. 完全沒回應 → 請你確認伺服器 `systemctl status gta6coop` 與雲廠商安全組。
3. 只看得到別人、看不到某個人 → 對方可能在 800 公尺外（插件不對遠處生成替身）。
4. 面板顯示「連線不穩」→ 網路丟包，等 8 秒會自動重連。

---

## 6. 安全性：沒有加密，請務必做這件事

本專案的 UDP 是**明文**，`--password` 只是防手滑（`fnv1a32` 不是防禦）。有人抓包就能看到位置、偽造來源。

**建議做法（任選一）：**

### 選項 1：Tailscale（最省事，推薦給朋友圈）

伺服器和每個朋友都裝 Tailscale，登入同一個網路。之後：

- 不用開任何雲防火牆 UDP 埠
- `host` 填伺服器的 Tailscale IP（`100.x.y.z`）
- 流量走 WireGuard 加密，外網掃不到

代價：朋友連線前要先開 Tailscale（開機自動啟動可解決）。

### 選項 2：WireGuard 自架

在雲主機上架 WireGuard，只發 peer 設定給朋友，`host` 填 WireGuard 內網 IP。
比 Tailscale 多一點設定，但完全自控、不依賴第三方。

### 選項 3：只加密碼 + 不公開 IP

至少做到：密碼用長一點、IP 只給朋友、不要把連接埠貼到公開群組。
這擋不住有心人，但擋得住掃描器誤連。

---

## 7. 替代方案（不租雲主機）

| 方案 | 做法 | 優點 / 缺點 |
|---|---|---|
| 家裡電腦當伺服器 | 開 `node server/index.js`，路由器把 UDP 24888 轉發到那台電腦 | 免費；但要有公網 IP、要處理路由器/NAT、電腦不能關 |
| Tailscale 內網 | 家里電腦 + 大家裝 Tailscale | 免公網 IP、免轉發；但朋友要裝 Tailscale、你電腦要開著 |
| Docker | `cd deploy && docker compose up -d`（見 `deploy/Dockerfile`） | 好升級、好隔離；多一層學習成本 |
| 雲函數 / 無伺服器 | ❌ 不適用 | UDP 長連線不適合 serverless |

---

## 8. 常見問題

**Q：朋友連不上，但我自己在本機 `127.0.0.1` 可以？**
A：99% 是雲廠商安全組沒開 UDP，或 Oracle 的 iptables。用 `check-server.ps1` 從外網測最快能分辨。

**Q：`check-server.ps1` 顯示「密碼錯誤」但我明明填對了？**
A：注意大小寫與前後空白；若伺服器端 `EXTRA_ARGS=--password xxx` 有引號會把引號算進密碼。改完要 `systemctl restart`。

**Q：延遲 150 ms 以上，能玩嗎？**
A：能連、但別人的位置會明顯延遲與跳動（插件會插值平滑）。把 `GTA6Coop.ini` 的 `interp_ms` 調高（例如 200–250）會比較順，但更「慢半拍」。

**Q：可以幾個人？**
A：建議 **≤ 17 人**（快照單包 1200 bytes 上限）。8 人以內體驗最穩。

**Q：伺服器要一直開著嗎？**
A：不用。沒人連線時它幾乎不耗資源（每 10 秒印一行統計）。想省錢可以開機時段才啟動。

**Q：會被雲廠商判定違規嗎？**
A：這台機器只轉發幾十 bytes 的座標封包，不儲存也不散佈任何遊戲檔案。但各家 ToS 不同，**請自行確認**；
本專案只提供中繼，不含任何 Rockstar 資產。

**Q：日誌中文變亂碼？**
A：PowerShell 的 `Receive-Job` 顯示問題，不影響伺服器。Linux 上用 `journalctl` 看是正常 UTF-8。

**Q：可以同時架很多個房間嗎？**
A：一個行程 = 一個房間（一個連接埠）。要開多房就複製多個 systemd 服務、各給不同 `PORT`。

---

## 9. 可視化面板（在雲主機上）

伺服器可以開一個唯讀的網頁面板：誰在線、在哪、跑多快、封包流量、加入/離開事件。
完整的本機用法見 **[../docs/DASHBOARD.md](../docs/DASHBOARD.md)**；這裡只講雲主機的部分。

### 推薦：只綁本機 + SSH 通道（不用開任何對外埠）

1. 編輯 `/etc/gta6coop/gta6coop.env`：

   ```ini
   DASHBOARD_PORT=8080
   DASHBOARD_BIND=127.0.0.1
   ```

2. 重啟並確認：

   ```bash
   sudo systemctl restart gta6coop
   sudo journalctl -u gta6coop -n 5     # 應看到「可視化面板：http://127.0.0.1:8080/」
   ```

3. 在**你自己的電腦**開 SSH 通道（保持開著）：

   ```powershell
   ssh -N -L 8080:127.0.0.1:8080 root@你的伺服器IP
   ```

4. 開獨立視窗（面板就在你自己的電腦上顯示）：

   ```powershell
   cd "<專案根>"
   pwsh -ExecutionPolicy Bypass -File .\tools\server-window.ps1 -RemoteServer 127.0.0.1 -DashboardPort 8080
   ```

這樣雲主機不對外多開任何埠、也不用 token。

### 替代：面板對外 + token（較不建議）

```ini
DASHBOARD_PORT=8080
DASHBOARD_BIND=0.0.0.0
DASHBOARD_TOKEN=一串很長的隨機英數字
```

- 雲廠商安全組要另外放行 **TCP 8080**
- 開視窗時帶 `-Token 那串token`
- 面板是**純 HTTP、沒有加密**（token 明文傳輸），只在信任網路或短期使用

### 效能影響

面板每 500 ms 組一次 JSON（玩家數 × 幾十 bytes），8 人時 CPU 佔用增加 < 1%，可忽略。
面板的任何錯誤都不會影響 UDP 中繼。


---

## 免雲主機：用自己的 Windows 電腦 + Radmin VPN

`deploy\windows-remote\` 有一包「遠端 Windows 部署包」：解壓 → 以管理員執行 `install-relay.ps1 -OpenFirewall -CreateTask -Start`，
朋友加入同一個 Radmin VPN 網路後連 `26.x.x.x:24888` 即可，不需要開路由器埠。

打包：`pwsh -File .\deploy\windows-remote\pack-remote.ps1` → `dist\GTA6CoopRelay-win.zip`
