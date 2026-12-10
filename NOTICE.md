# NOTICE — 第三方元件與授權

GTA6Coop 本體（`plugin/`、`server/`、`scripts/`、`deploy/`、`tools/`、`docs/`）以 **MIT** 授權發佈，
內容見 [`LICENSE`](LICENSE)。

本專案**不包含**任何 Rockstar Games / Take-Two Interactive 的遊戲檔案、素材、資料表或密鑰；
使用者必須自備自己合法持有的遊戲副本。

---

## 隨附（vendored）的第三方元件

### 1. ViceHook — `vendor/vicehook/`

- 內容：`ViceHook.dll`、`ViceMenu.asi`、`SDK/inc/*.h`、`SDK/lib/ViceHook.lib`、`SPAWNING.md`
- 作者：Ethan Aldrich（`0x000null`）
- 上游：<https://github.com/0x000null/vicehook>
- 授權：**MIT**，© 2026 Ethan Aldrich
- 完整授權文字：`vendor/vicehook/LICENSE-ViceHook.txt`

ViceHook 是 GTA VI（Xbox Series v1.0.2.1）的 script hook 與 `.asi` 載入器，本專案的客戶端插件
必須由它載入。本專案未修改其二進位，僅原樣隨附以便使用者免編譯安裝。

### 2. `natives.h` 的資料來源 — ScriptHook VI / NativeDB

- 檔案：`vendor/vicehook/SDK/inc/natives.h`（由 ViceHook 專案依 NativeDB 產生）
- 來源：<https://github.com/modpapi/scripthook-vi>
- 授權：**CC BY 4.0**（Creative Commons Attribution 4.0 International）
- 說明：這是 native 函式的名稱／id／簽名對照表，屬資料而非可執行碼。

### 3. 相容層（未隨附，僅相依）

- **LarpCity / VIctory** — <https://github.com/larpcity/larp>，**GPL-3.0-or-later**
- 本專案**不包含**其任何程式碼；使用者的遊戲是透過該相容層在 Windows 上執行。
  兩者僅為執行期關係（LARP 載入 ViceHook，ViceHook 載入本插件）。

### 4. Node.js 執行期

- 中繼伺服器只用 Node.js 內建模組（`node:dgram`、`node:http`、`node:crypto`、`node:fs`、`node:path`），
  不含任何 npm 套件。

---

## 商標與免責

Grand Theft Auto、GTA、Rockstar Games 為 Take-Two Interactive 之商標。
本專案與 Rockstar Games / Take-Two Interactive 無任何關聯，未獲其授權或背書。
本專案僅供個人技術研究與朋友間的私人連線使用，不提供任何官方線上服務的連線能力。
