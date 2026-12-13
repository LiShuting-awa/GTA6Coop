# Changelog

本專案的變更記錄。格式參考 [Keep a Changelog](https://keepachangelog.com/zh-TW/1.1.0/)，
版本號遵循 [Semantic Versioning](https://semver.org/lang/zh-TW/)。

## [Unreleased]

### 新增 — 單檔 .exe 啟動器（Windows，免安裝 Node.js）

- `launcher\build-exe.ps1`：把啟動器打包成 `dist\GTA6CoopLauncher.exe`（約 89 MB，
  x86-64、**GUI 子系統**所以不會閃黑框）
- 用 **Node SEA**（Single Executable Application）：`index.html` 與
  `GTA6Coop.ini.example` 以內嵌資產載入，執行期解到 `%LOCALAPPDATA%\GTA6Coop\`
- **自寫 PE 資源注入**（Win32 `BeginUpdateResource/UpdateResource`）寫入 `NODE_SEA_BLOB`
  並改寫 PE 標頭為 GUI 子系統 —— **不需要 postject 或任何 npm 工具**
- 產生並嵌入多尺寸（16/32/48/256）六角圖示
- 自動開 Edge/Chrome app 視窗（`--app`、隔離的 window-profile）、關窗即結束、
  埠被佔用時自動換埠、`--no-window` / `--headless` 供測試

### 驗證

- `node --check launcher/server.js`、`build-exe.ps1` AST 檢查、`launcher-test` 26/26
- 獨立環境（隔離 `LOCALAPPDATA`）實跑 exe：`/healthz` 200、`/api/state` v1.2.0、
  內嵌 UI 60.3 KB、log 寫入 `%LOCALAPPDATA%\GTA6Coop\launcher\launcher.log`
- PE 標頭：machine `0x8664`、subsystem `2`（GUI）

### 新增 — 啟動器變成伺服器大廳（`launcher/`）

原本的右側是一張只讀的「伺服器狀態」表。現在它是入口：搜一台 → 點它 → 按玩，三步完事。

- **局域網發現**：`scanLan` 往 `255.255.255.255` 與每張網卡的定向廣播各問一次 `INFO_REQ`，
  把**回應的來源地址**當可連地址 —— 架服的人不用查自己是幾號機，玩的人不用問地址。
  用既有 0x0A/0x0B 封包，不建會話、不留幽靈玩家，伺服器端一行都不用改
- **端口欄**（`24889` 或 `24889, 24900-24902`，上限 12）：朋友改了 `--port` 時掃得到他，
  預設埠一定會問
- **一台伺服器只佔一列**：實測同一台中繼在 Radmin VPN 與局域網各回一次，所以
  `groupRoutes` 把「名稱／上限／Hz／是否需要密碼／開機時間（±3s）」全對得上的回覆合併，
  其餘地址留成**路由膠囊**；合併保序、寧可多列也不把兩朋友的伺服器併成一台
- **大廳 UI**：列就是選項（點擊 / ↑↓ / Enter / Esc 清篩選 / `/` 聚焦搜尋），篩選含每一條路由；
  地址欄打完就進收藏並被探一次（半截 `192` 不會被存成鬼）；按玩把後端的 `code` 翻成下一步：
  `NEED_PASSWORD` 聚焦密碼欄、`UNREACHABLE` 問要不要照常啟動、`NO_PLUGIN`/`NO_HOOK` 問硬啟動、
  `ALREADY_RUNNING` 重新整理
- **收藏記路由**：`servers.json` 每台最多 4 條其他地址，重開啟動器也切得回去

### 修復 — 都是把大廳跑起來時抓出來的

- `scanLan` 拋 `ReferenceError: host is not defined`（`probeServer` 留下的一行）——發現功能從沒活過
- `readSelectionField` 用 `'profileId' in patch` 判斷，於是 `/api/select` 不帶 profileId 時
  把玩家選的角色抹掉；改成 `undefined`＝保持、`null`＝明確清掉
- `upsertServer`：只改名字會把密碼抹成空字串（改成先按 `host:port` 找到既有記錄當底）；
  `{...existing, ...entry}` 會讓被清的 `routes` 復活（改成明確 delete）
- `writePluginConfig`：清單只由收藏重建，所以「剛玩的那台」下次啟動就憑空不見；ini 鍵被寫成
  `host =127.0.0.1`（少了空格）
- `parseAddress`：接受 `../../x:24888`（主機名 `..`）、拒絕 `h : 24888`（尾端沒 trim）
- 按玩時新建的預設角色停在 `sanitizeProfile` 的 `127.0.0.1:24888`，那台又被列表聯集併進來，
  大廳就多出一條玩家沒見過的死列
- 前端一律改走 `asEndpoint`/`displayAddr`，`data-alts` 改用 JSON：舊的 `split(':')` 會做出
  `undefined:NaN` 的路由膠囊，而且任何 IPv6 字面量都會被切爛；切到非主路由後整列也不再高亮
- 玩家可見字串統一簡體（註解仍繁體）；「N 条路由」改成「N 个地址」——舊說法把主路由算得不一致

### 驗證

- 啟動器自測 **26/26**（新增 `groupRoutes`、收藏路由、`detectPaths` 隔離、逐因啟動碼）
- 沙箱預覽實例端到端：打真的中繼（24889）→ 掃到、兩個介面合併成一列兩個地址、
  路由膠囊往返、按玩回報 PID、`UNREACHABLE` 走確認、外掛 ini 與清單寫對、`selected.json` 無密碼
- 測試與驗證全程 `LOCALAPPDATA` 指向暫存、`GTA6COOP_LARP` 釘在假安裝（新增這個環境變數，
  指定無效時一律回 null，絕不退回使用者真正的 LARP）
- 仍未實測：真的遊戲程序（`launched.txt` 那條路徑在沙箱裡起不來，是預覽環境殺掉 detach 的孫進程，
  不是啟動器的問題）——需要一次真機按玩

## [1.2.0] — 2026-12-11

### 新增 — IPv6 / 公網連線

- **中繼伺服器預設 dual-stack**：同一顆 `udp6` socket（`ipv6Only: false`）同時收 IPv4 與 IPv6；
  系統沒有 IPv6 時自動退回 `udp4`，既有 IPv4 玩家完全不受影響
- **插件支援 IPv6**：`getaddrinfo` 改 `AF_UNSPEC`，依位址字面挑偏好；`[::1]:24888` 方括號寫法可用；
  選單/HUD 顯示 IPv6 時自動加方括號
- **伺服器清單** `[IPv6]:port` 解析（`SplitHostPort`），未加括號的純 IPv6 使用預設埠
- **工具**：`check-server.ps1`、`verify-wire.js`、`sim-players.js`、啟動器 `probeServer`/`parseAddress`
  全部支援 IPv6；日誌/事件用正規化位址（`::ffff:1.2.3.4` → `1.2.3.4`）
- 遠端部署包 README 新增「公網 IPv6」章節（DDNS AAAA、朋友端也要 IPv6、否則走 Radmin VPN）

### 驗證

- 本機 dual-stack relay：`udp :::24999 family=IPv6 (dual-stack)`
- IPv4 客戶端（127.0.0.1）與 IPv6 客戶端（::1）都通過 `check-server`（RTT 4 ms）與 `verify-wire`（18/18）
- 伺服器自測 27/27；插件 MinGW 編譯通過（604.4 KB）
- 尚未在遊戲內用公網 IPv6 實測（需要一次真實 v6 環境）


### 變更 — 遊戲內 UI 重做（去 AI 味）

- **F7 選單**：拿掉青色強調與左側粗亮條，改成近黑面板 + 灰階層次 + **單一琥珀強調色**；
  6 種字級收斂成 5 級；改成「名稱／位址／狀態」三欄對齊，列與列之間只留 1px 細線；
  選取列改為淡底 + 1.5px 左緣；捲軸改貼右緣細條；底部快捷鍵提示分左右兩組。
- **F5 HUD**：移除版本號；改成「狀態＋延遲」／「伺服器名＋人數」兩行表頭；
  玩家列改為 名稱（左）／「車」「亡」固定欄／距離右對齊；列間加細線。
- 連線中的伺服器改用 **4.5px 綠色小方塊** 標記（原本是彩色圓點）。
- 空清單、探測中、沒有回應、已連線、死亡、在車上都有明確視覺狀態。
- 新增 `docs/UI_GAME.md`（顏色／字階／版面規範）與 `docs/preview/game-ui.html`
  （同座標 Canvas 預覽，不進遊戲也能對照）。
- 只動繪製程式與配色常數；連線、探測、鍵盤邏輯完全沒改。

### 變更 — 網頁面板改成「日落玻璃」（`server/public/index.html`）

原本七張一模一樣的深色卡片、四個面板各一條發光青條——區辨度全交給了裝飾而不是內容。
改成一扇玻璃上的儀表：紫暮天空在玻璃後，餘燼從左下地平線升起。

- **漸層只准出現兩處**：天空背景與商標六角。其餘全是平色；面板只有一個厚度層
  （面／頭／槽），不再堆三層半透明
- 七張等寬卡 → **一扇玻璃上七格**，分隔線畫在格自己的緣上，所以任何欄數、任何斷點
  都不會露出外框線（1080 是 4+3 兩列、720 是 2 欄四列、480 單欄）
- 字體：**Bahnschrift SemiCondensed**（Windows 內建設備體，實測解析成功非 fallback）
  給商標與面板標題；所有會跳動的數字一律等寬 tabular
- 拿掉 `VICE NEON //` 全大寫眉標，改成一句說明這頁是什麼
- 曲線拿掉 `shadowBlur` 自發光與綠色漸層洗色；**封包/秒 出** 不再用 `COL.air`——
  同一個紫同時代表「空中」徽章與一條序列，是兩件無關的事
- 畫布讀不到 CSS 自訂屬性，所以 `:root` 色票在 JS 有第二份副本；原本散在繪圖程式裡
  的 ~25 個 `rgba` 字串全收進那張表，改色只動兩處
- **色票以 WCAG 驗算**：11 個複合面（玻璃/頭/格 × 四段天空）上文字四階皆 ≥ 4.7:1、
  六個語意色皆 ≥ 5.1:1；`t-3` 是下限，再暗就過不了
- 完成**玩家搜尋篩選**：JS 早就寫好了（`playerMatches()`、五類計數、無結果態），
  但從來沒有對應的標記與樣式，所以這個功能是看不見的。補上搜尋框、狀態摘要條，
  並把「有玩家但不符合搜尋」與「沒人上線」分成兩種狀態說

### 變更 — 啟動器換上同一套「日落玻璃」（`launcher/public/index.html`）

啟動器原本是另一套視覺語言（霓虹粉／青、每張卡一條發光條、全大寫英文副標），
和剛改完的伺服器面板放在一起像兩個不同產品的介面。改成同一套令牌，兩塊面板現在是同一家族。

- **令牌直接沿用**：`--night`/`--glass`/`--cell`/`--edge`/`--toplight`、文字四階、
  餘燼-薄荷-琥珀-玫紅四個語意色、Bahnschrift SemiCondensed 顯示體，全部與
  `server/public/index.html` 同值。漸層照樣只准兩處（天空、商標六角）
- 天空改用 `position: fixed`：啟動器是會捲動的長頁，捲動時天空不動、玻璃在牠前面滑過
- **色票沿用同一套驗算**：27 組承載文字的組合 0 失敗，文字四階最低 4.70:1、
  語意色最低 4.99:1（玻璃層以天空最亮處複合後取最差算）。焦點環的
  `accent-tint` 不承載文字（是框外的 3px 擴散），另計 7.95:1
- **一個顏色只講一件事**：`accent`＝通了/在線（探測可達、會話 ONLINE、環境 READY）、
  `warn`＝要你看但不是錯、`bad`＝明確失敗（缺路徑、缺外掛、伺服器沒回應）。
  四格摘要的 `.pink` 是 JS 寫死的舊類別名，語意改判為 `warn`——「角色配置 0」
  是要你去建的邀請，不是錯誤
- `pill` 與 `tag` 本來長一樣（都是全圓膠囊），現在分開：`pill`＝頂欄即時狀態
  （全圓、帶圓點）、`tag`＝角色屬性（方角、無點）。形狀不同是資訊
- 拿掉五個英文副標（`Character Loadouts`、`Network Radar`…）與 `VICE NEON //` 眉標：
  那只是把中文標題重講一遍，沒有資訊
- `--good` 留成 `var(--ok)` 的別名——`renderServers()` 的內聯 style 寫死
  `var(--good)/--warn/--bad`，刪掉舊名會讓伺服器狀態欄全部失色
- 修掉一個窄幕下的真實溢位：角色卡的姓名格不可壓縮，長名字把整張卡撐出面板。
  加 `min-width: 0` 與暱稱的省略號後，375px 下溢出元素為零
- JS 邏輯一行未動：`<script>` 287 行逐行比對，只差一行——`renderHeader()` 寫的
  品牌字串 `Vice Neon Control Deck` → `启动器`。標記同理：把備份檔加上預期的 11 處
  改動後與成品逐字相符，證明沒有其他漂移

### 新增 — 角色庫啟動器（`launcher/`）

- Node.js（零相依）+ 單頁網頁 UI，以 Edge/Chrome 獨立視窗開啟（`launcher\啟動啟動器.bat`）
- 角色庫：每個角色記住自己的暱稱、伺服器、同步選項，以及一份存檔備份（實測 18 個檔案 / 1.3 MB）
  - 還原前自動快照目前存檔
  - 備份與還原前檢查遊戲是否在執行，執行中拒絕
  - 存檔位置自動偵測（`data\<titleId>\saves\<num>\<guid>`，取最新的資料夾）
- 一鍵啟動：套用角色設定後，用 `bin\launch.ps1` 以 X／S 模式啟動遊戲，可停止
- 伺服器狀態：沿用 G6CP 的 `INFO_REQ` 探測人數／延遲／密碼，不會加入伺服器
- 遊戲日誌尾段，以及環境路徑檢查（LARP／遊戲／存檔／外掛是否就緒）
- 資料存在 `%LOCALAPPDATA%\GTA6Coop\launcher\`，不寫進 repo

### 驗證

- 已自動化驗證：路徑偵測、角色 CRUD、套用設定、備份、還原、伺服器探測、啟動與停止腳本
- 尚未驗證：真實遊戲啟動流程，需要實際進一次遊戲
- 日落玻璃面板：以 `server/lib/protocol.js` 的編碼器送真實位元組（不是 mock）驅動，
  在 1440×900／1024×768／375×812 三檔檢視確認過列、膠囊、血條、軌跡、曲線、
  加入／離開／拒絕事件與篩選兩種結果；`selftest.js` 27 項、`verify-wire.js` 18 項全綠，
  控制台無錯誤。**尚未**用真實 C++ 客戶端跑過——面板改的是呈現層，`<script>` 的
  邏輯除色票副本外一行未動
- 日落玻璃啟動器：以真實啟動器後端（`/api/state`、`/api/servers`）跑三檔檢視
  1440×900／1024×768／375×812，逐項查過頂欄四顆膠囊的四種顏色、四格摘要的
  `accent`/`warn` 判色、角色卡（含關掉的屬性、無備份時停用的還原鈕、長名省略號）、
  表單開啟與焦點、伺服器雷達的可達／不可達、路徑問題框、成功與失敗兩種 toast、
  角色庫與雷達兩種空態；頁面橫向溢位為零、控制台無錯誤或警告。
  狀態是以攔截 `fetch` 的合成回應驅動（不發 POST，不動真實角色設定）

### 修正 — 文件與實作對齊（v2 升版時欠的帳）

`docs/PROTOCOL.md` 多處仍停在 v1，逐條改回與 `server/lib/protocol.js`、`plugin/src` 一致：

- 標題與各處「v1」標籤 → **v2**；§6 的 `HELLO`／`STATE` 測試向量重寫為 v2 位元組
  （標頭 version `02`、`STATE` 補上尾端 `vehicleModelKey` + `weaponHash` 共 46 bytes），
  與 `selftest.js` 的斷言逐字相同
- §2.5／§2.4 有三列被寫成單行（內含字面 `\n`），Markdown 表格整個爛掉 → 拆回正確的三列
- §3「`seq` 不比 `lastSeq` 大就覆蓋但不更新 `lastSeq`」自相矛盾 → 改成實作的**整包丟棄**
- §3 的 `count` 上限 63、`nameLen <= 12` 等數字在程式裡不存在 → 改為 `MAX_SNAPSHOT_PEERS = 17`
  加輪替轉發，並寫明 17×24 bytes 暱稱（1288 bytes）會超 1200、靠輪替補上
- §5「`heading` 超界就丟包」與實作相反 → 正規化到 `[0,360)` 後照常轉發，只有非有限數才丟
- §3 客戶端狀態機少了 STALE 的 8 秒重握手；並註明 `WELCOME.sessionId` 目前只寫日誌、未用來判定換伺服器
- `docs/SERVER_BROWSER.md` 與 `plugin/src/menu.h` 的「選單開著時擋鍵盤」→ 實際只擋手把，
  鍵盤必須放過去否則插件自己收不到按鍵（`blockGameInput(2)`）
- `docs/DASHBOARD_API.md`：`server.version` 1 → 2、`pluginVersion` 0.1.0 → 1.1.0，
  補上契約漏寫的 `serverName`、`onFoot`、`inAir`
- `server/README.md`：目錄結構補 `lib/dashboard.js`、`public/`、`package.json`；
  「沒有 package.json」→「有 package.json 但無 dependencies」；啟動日誌範例 v2；
  §7「`STATE` 沒有載具欄位、`vehicleModelKey` 一律送 0」是 v1 的舊話，改為 v2 的原樣轉發；
  §8 十二條「契約歧義」中有六條已被本次修訂消除，剩下的重新整理為「實作取捨」
- `deploy/README.md`：驗證用日誌與三處「v1」標題 → v2
- `docs/NATIVE_MAP.md`：三十多處 `README.md` 引用其實指上游 ViceHook README（本倉庫沒有那個檔）
  → 在 §0 前加引用慣例說明；6,820/6,829 的出處寫明是上游
- `tools/verify-wire.js`：檢查標題「vehicleModelKey 為 0（v1 未使用）」→「（步行）」，
  並補一條「weaponHash 為 0（徒手）」——v2 的兩個新欄位以前只驗了一個
- **測試項數 16 → 18**：文件一直寫「16 項」，但 v2 加的「`STATE` 封包長度 = 46 bytes」那項從來沒被
  計進去（實際 17），再加上面的 weaponHash 就是 18。README／CONTRIBUTING／CHANGELOG／CI 步驟名
  全部改成實跑出來的數字：`verify-wire.js` 18 項、`selftest.js` 27 項，兩者全綠
- `docs/NATIVE_MAP.md` §14 第 12 點的建議是錯的：它說「重生後用重送 `HELLO` 更新 modelKey」，
  但伺服器的冪等分支直接回舊 `playerId` 並保留第一次的 model key，新值被無視（`server/index.js` 的
  `existing` 判斷）。改成寫明真正可行的做法（`BYE` + `HELLO`，代價是換 `playerId`）與為何不該這樣做
- `SECURITY.md`：支援版本補 1.1.x
- 兩份 README 重寫：拿掉行銷語氣、合併重複段落、把「還沒實測的 v1.1 功能」從「已驗證」清單裡拆出來

### 影響

- **協定欄位、伺服器與插件的執行期行為都沒改**，裝起來照舊能用
- 程式碼只動了測試與 CI 字串：`tools/verify-wire.js` 多一條斷言（18 項）、改一行標題；
  `.github/workflows/ci.yml` 只改步驟名稱的字串，跑的指令完全沒變
- `docs/PROTOCOL.md` 仍是兩端唯一契約；下次改協定時，契約、`protocol.js`、C++ 解碼器要一起改，
  並且**不要再引用 PROTOCOL.md 的行號**（會漂移），改引 §N 小節編號

## [1.1.0] — 2026-12-10

### 新增 — 同步能力（協定 v2）

- **走路／跑步動畫同步**：遠端替身改用 `TASK_GO_TO_COORD_ANY_MEANS` 導航前進（會播走路/跑步動畫），
  只有距離 > 20 m 或靜止時才硬設座標；傳送前先 `CLEAR_PED_TASKS`。
- **載具同步**：發送端在 `STATE` 帶上 `vehicleModelKey`（u64）；接收端用 `spawnVehicle()` 生成對應載具、
  `SET_PED_INTO_VEHICLE()` 把替身放上車，之後同步載具座標與朝向；下車後把載具無害化。
  載具生成失敗會自動退回「只顯示行人」並記錄日誌。
- **武器顯示同步**：發送端帶 `weaponHash`（u32，`GET_CURRENT_PED_WEAPON`）；接收端用
  `SET_CURRENT_PED_WEAPON` 讓替身拿著同一把武器（純視覺，不做傷害同步）。
- 三個功能都可用 `GTA6Coop.ini` 單獨關閉（`sync_anim` / `sync_vehicle` / `sync_weapon`）。

### 變更 — 協定 v2（破壞性）

- `STATE` 34 → **46 bytes**：新增 `vehicleModelKey`(u64)、`weaponHash`(u32)
- `PEER` 47 → **51 bytes**：新增 `weaponHash`(u32)
- `version` 由 `1` 升為 **`2`**；客戶端與伺服器必須同時更新，舊版回 `REJECT(2)`
- 更新 `docs/PROTOCOL.md`、`server/test/selftest.js`（27 項）、`tools/verify-wire.js`（18 項）、
  `tools/sim-players.js`、`tools/testrelay.js`

### 驗證

- 伺服器自測 27/27、協定位元對齊 18/18（v2）
- 插件以 MinGW 編譯通過（604 KB，x64 DLL）
- **尚未在遊戲內實測**動畫/載具/武器的視覺效果（需要一次進世界測試）
## [1.0.0] — 2026-12-10

首個公開發行。目標遊戲版本：**Xbox Series v1.0.2.1**（PE timestamp `0x6AF783D4`），
執行環境：**LarpCity v1.2.6-rc.1** + **ViceHook 0.3.2**。

### 新增 — 客戶端插件（`plugin/`，C++ `.asi`）

- 以 ViceHook 的 6,820 個 native 為基礎的聯機插件，`mods\` 目錄載入、`scriptRegister` 註冊
- 遠端玩家同步：`spawnPed()` 生成 NPC 替身、每幀寫入座標／朝向、120 ms 插值、離線清理
- 位置串流：可設定 5–50 Hz；距離超過 800 m 不生成替身
- 遊戲內 **F7 伺服器列表**：`INFO_REQ/INFO_RES` 探測（人數／延遲／是否需要密碼／伺服器自報名稱／運行時間）、
  方向鍵選擇、`Enter`/`F` 連線、`R` 重探、`A` 手動輸入位址、`H` 說明、`Esc` 關閉
- 手動輸入的伺服器自動寫回 `GTA6Coop.servers`
- 自動記住上次連線的伺服器（`GTA6Coop.lastserver`），重開遊戲自動連回
- 遊戲內 **F5 狀態面板**：伺服器名稱／位址、人數、延遲、各玩家距離與狀態
- **F6** 重連、**F3** 遠端玩家名牌（預設關）
- 完整 INI 設定（`GTA6Coop.ini`）：伺服器、暱稱、密碼、同步頻率、插值、座標寫入方式、heading 單位、UI 開關、快捷鍵
- 載入失敗時產生 `GTA6Coop.loadfail.log` 並說明缺少的導出函式
- 所有進入點包例外處理，單幀錯誤不會拖垮遊戲行程

### 新增 — 中繼伺服器（`server/`，Node.js）

- UDP 中繼（預設 `0.0.0.0:24888`），純內建模組、零 npm 相依
- G6CP v1 協定：`HELLO/WELCOME/REJECT/STATE/SNAPSHOT/BYE/PING/PONG/CHAT/INFO_REQ/INFO_RES`
- 連線狀態機：HELLO 冪等、6 秒超時、BYE 立即移除、每來源 200 pkt/s 限流
- 輸入驗證：座標/heading 合理性、舊 `seq` 不覆蓋新位置、暱稱與聊天清洗、UTF-8 安全截斷
- SNAPSHOT 每包 ≤ 1200 bytes、count ≤ 17、超過人數時輪替轉發
- `--name` 設定伺服器顯示名稱
- **唯讀可視化面板**（`--dashboard <port>`）：`GET /`、`/api/state`、`/events`（SSE）、`/healthz`；
  可選 `--dashboard-token`；預設只綁 `127.0.0.1`
- 可選事件回呼 `options.onEvent(kind, data)`（`join` / `leave` / `reject`）
- 結構化日誌、統計行、SIGINT/SIGTERM 乾淨關閉

### 新增 — 網頁面板（`server/public/index.html`）

- 深色遊戲 HUD 風格、單一 HTML、無 CDN／外部依賴
- 統計卡片、玩家列表（增量更新不閃爍）、小地圖（自動縮放＋軌跡＋比例尺）、
  60 秒歷史曲線、事件記錄
- SSE 優先、斷線自動退回輪詢並重連

### 新增 — 部署與工具

- `deploy/install-linux.sh`：Ubuntu/Fedora 一鍵安裝（systemd 服務、開機自啟、自動重啟）
- `deploy/gta6coop.service`、`run-server.sh`、`gta6coop.env.example`（`SERVER_NAME`、`DASHBOARD_*`）
- `deploy/Dockerfile`、`docker-compose.yml`
- `deploy/README.md`：選機、安全組（UDP！）、上傳、安裝、驗證、維運、SSH 通道看面板
- `deploy/client-pack/` + `scripts/pack-client.ps1`：產生朋友一鍵包（含已填好的設定與伺服器清單）
- `scripts/install.ps1`：本機部署／備份／卸載
- `tools/server-window.ps1` + `啟動伺服器視窗.bat`：Edge/Chrome app 模式開獨立面板視窗（關窗即關伺服器）
- `tools/check-server.ps1`：不開遊戲先測連線（RTT、人數、密碼、常見失敗原因）
- `tools/testrelay.js`：單機模擬第二名玩家
- `tools/sim-players.js`：模擬多名玩家繞行，供面板測試／截圖
- `tools/verify-wire.js`：客戶端解碼 vs 真實伺服器的位元級對齊驗證

### 新增 — 文件

- `docs/PROTOCOL.md`：G6CP v1 完整規格（含 §2.9 查詢封包、測試向量）
- `docs/NATIVE_MAP.md`：69 個 native 的 id／簽名／信心等級／風險
- `docs/DASHBOARD.md`、`docs/DASHBOARD_API.md`：面板使用與 JSON 契約
- `docs/SERVER_BROWSER.md`：遊戲內伺服器列表、清單檔格式、快捷鍵
- `README.md`、`README.en.md`、`NOTICE.md`、`CONTRIBUTING.md`、`SECURITY.md`
- `plugin/GTA6Coop.servers.example`：伺服器清單範本

### 修正（開發期間實測發現）

- **heading 單位**：`GET_ENTITY_HEADING` 在 v1.0.2.1 回傳的是**弧度**，先前當成角度會讓遠端玩家面向錯 57 倍
  （以 `GET_ENTITY_FORWARD_VECTOR` 實測反推確認，協定統一用「度」）
- **64-bit model key**：SDK 標頭把 `GET_ENTITY_MODEL` 宣告成 32-bit `Hash`，改用原始 `nativeCall` 取滿 8 bytes
- **UTF-8 暱稱截斷**：`Sanitize()` 會把最後一個中文字吃掉，改為安全的截斷邏輯
- **HELLO 的 model key**：握手前先讀一次本地玩家，避免送出 `0`
- **斷線重連**：8 秒收不到快照即重新握手（原本會永遠卡在 STALE）
- **`blockGameInput`**：原本連插件自己的鍵盤事件一起擋掉，導致選單開著就無法操作；改為只擋手把導航
- **`KeyName()`**：共用 static buffer 導致同一次日誌中兩個按鍵名互相覆蓋
- **啟動器 `-NoWindow`**：`finally` 會把剛啟動的伺服器殺掉
- **啟動器輸出重導向**：`Start-Process -RedirectStandardOutput` 讓 PowerShell 等待子行程串流而卡住；改用 `.cmd` 包裝器
- **`DELETE_ENTITY` 參數**：標頭宣告為單一 `Any`（實體參照的位址），改為傳指標並預設只「無害化」不刪除
- **面板卡片數值被截斷**：「進/出」雙數值卡片改用較小字級與等寬數字

### 已知限制

- 只同步位置與朝向；無動作／載具／武器／任務同步
- 伺服器不做權威模擬；無加密、無持久化、無黑名單／踢人
- v1 建議 ≤ 17 人
- 從遊戲內清單按 `Enter` 切換伺服器之流程，在測試機因合成輸入限制無法自動化驗證

[1.1.0]: https://github.com/LiShuting-awa/GTA6Coop/releases/tag/v1.1.0
[1.0.0]: https://github.com/LiShuting-awa/GTA6Coop/releases/tag/v1.0.0
