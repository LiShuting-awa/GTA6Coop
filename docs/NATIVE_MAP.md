# GTA6Coop — ViceHook native 對照表（NATIVE_MAP v1）

**這份文件的唯一用途**：讓寫 C++ 插件的人可以「照抄」每一個 native 的 id、簽名、信心等級與呼叫方式，不必再回頭翻 13,831 行的 `natives.h`。

**鐵則**：文件裡每一個 native 都必須能在 `natives.h` 的某一實際行找到，行號標在每一列。若需求在標頭裡不存在，本文件寫「**不存在**」，**不拿相似名稱頂替**。

**引用慣例**：本文件寫的 `README.md` 一律指**上游 ViceHook 的 README**（<https://github.com/0x000null/vicehook>，
未隨附在本倉庫，要查行號得去上游看），**不是** GTA6Coop 專案根目錄的 `README.md`。
其餘 `natives.h` / `main.h` 指 `vendor/vicehook/SDK/inc/` 下的隨附檔案。

---

## 0. 來源、版本與統計（全部實測，不是印象）

| 項目 | 值 | 出處 |
|---|---|---|
| 遊戲建置 | `game_scarlett_master.exe` 1.0.2.1，PE timestamp `1794606036` | `natives.h` L9；`main.h` L80 |
| `natives.h` 行數 | **13,831** 行 | 檔案實際行數 |
| native 函式數 | **6,829** 個（每個都是 `static inline` 包裝） | 全檔 `static inline` 計數 |
| namespace 數 | 54（`AICOVERPOINT` … `_UNNAMED`） | `natives.h` L13–L13831 |
| 信心註解 | 每個 native 宣告的**上一行**固定一行 `// <信心等級>` | `natives.h` L7–L8 說明 |
| 執行時可綁定比例 | 6,829 個已知 id 中 **6,820** 個在 1.0.2.1 綁得上（9 個可能找不到 → 用 `nativeExists()` 檢查） | 上游 ViceHook README L189–L190（未隨附：github.com/0x000null/vicehook） |
| 本文件覆蓋的 native | 69 個（全部逐一以本機 grep 對過行號，見附錄 A） | — |

### 0.1 信心等級統計（整個標頭，實測）

| 等級 | 數量 | 佔比 | 意義（依 `natives.h` L7–L8 與 `README.md` L199–L201） |
|---|---|---|---|
| `verified-high` | 20 | 0.3% | 名稱在遊戲內驗證過 |
| `verified-medium` | 18 | 0.3% | 同上，信心略低 |
| `verified-descriptive` | 22 | 0.3% | 同上，屬「描述性」命名 |
| `verified-deny` | 2 | 0.03% | 遊戲內驗證「被拒絕」（`VI_CRASH_NOW_*`，故意崩潰，**永遠不要用**） |
| `corroborated` | 1,165 | 17.1% | 名稱由程式碼佈局推得，**未在遊戲內逐字驗證** |
| `inferred-high` | 29 | 0.4% | 由佈局推測 |
| `inferred-medium` | 194 | 2.8% | 由佈局推測，信心更低 |
| `guide` | 550 | 8.1% | **第三方名稱，完全未驗證** |
| `guide-order-conflict` | 53 | 0.8% | 第三方名稱且順序有衝突，**不可信** |
| `unnamed` | 4,776 | 69.9% | 無名稱，只有 `_0x<id>` |
| **合計** | **6,829** | 100% | — |

> **結論先講**：整個 SDK 只有 **62 個** `verified-*`（0.9%）。本專案要用的核心 native 幾乎都集中在 `ENTITY` / `PED` / `PLAYER` 三個 namespace，其中 **部分只有 `corroborated`**。這不代表不能用，但代表**參數語意有可能錯**，所以每一項都要標風險、都要有「第一次上機先驗證」的動作（見 §14、§15）。

### 0.2 標記法

- `verified-*` → 名稱可信；參數語意仍可能未知（`Any` = 未知，`README.md` L201 明講）。
- `corroborated` → 名稱可信度高，但**沒有實機驗證**。本文件用到很多這種，會逐項標風險。
- `inferred-*` / `guide` / `unnamed` → **v1 一律不用**。
- 行號格式：`L1006` = `natives.h` 第 1006 行（1-based）。信心註解在 `L1006 - 1 = L1005`。

---

## 1. TL;DR — 可直接照抄的 v1 清單

完整說明在 §12、§13，這裡只放結論：

**v1 要用的（13 個核心 + §12.2 的 7 個強烈建議）**

```
PLAYER::PLAYER_PED_ID                       verified-medium
ENTITY::GET_ENTITY_COORDS                   verified-medium
ENTITY::GET_ENTITY_HEALTH                   verified-high
ENTITY::GET_ENTITY_MAX_HEALTH               verified-high
ENTITY::SET_ENTITY_COORDS                   verified-medium
ENTITY::SET_ENTITY_INVINCIBLE               verified-medium
ENTITY::GET_ENTITY_MODEL  → 用 raw u64      corroborated（64-bit 語意有實機佐證）
ENTITY::GET_ENTITY_HEADING                  corroborated
ENTITY::SET_ENTITY_HEADING                  corroborated
ENTITY::DOES_ENTITY_EXIST                   corroborated
ENTITY::IS_ENTITY_DEAD                      corroborated
spawnPed(...)                 ← SDK 函式，不是 native（main.h L77）
WAIT(0) / scriptWait(0)       ← SDK（main.h L23–L24）

（強烈建議）
ENTITY::SET_ENTITY_AS_MISSION_ENTITY        corroborated
PED::SET_BLOCKING_OF_NON_TEMPORARY_EVENTS   corroborated
nativeExists() / logLine() / getGameVersion()  ← SDK
MISC::GET_GAME_TIMER                        verified-high
```

**v1 先不要碰**：載具同步、畫面投影名牌、地面貼合、關係群組、TASK 系列、碰撞開關、DELETE 家族、血量寫入、任何 `Any` 參數語意不明的 native、任何 guide/unnamed。（理由在 §13）

---

## 2. 基礎型別與呼叫機制（先看這段，不然後面一定踩雷）

### 2.1 型別（`types.h`）

| 型別 | 實際大小 | 說明 | 行號 |
|---|---|---|---|
| `Any` | 8 bytes | 一個原始 cell，`typedef uint64_t Any` | `types.h` L9 |
| `Hash` | **4 bytes** | `typedef uint32_t Hash` — 32-bit，**不是** model key | `types.h` L10 |
| `BOOL` | 4 bytes | `typedef int BOOL` | `types.h` L11 |
| `Entity` / `Ped` / `Vehicle` / `Object` | **16 bytes = 2 cells** | 不透明參照；`Ped`/`Vehicle`/`Object` 都是 `Entity` 的 typedef | `types.h` L21–L29 |
| `Vector3` | **16 bytes = 2 cells** | x,y 打包在第一個 cell，z 在第二個；第 4 個 lane `_w` 忽略 | `types.h` L31–L35 |

- `Entity` 有 `valid()`（全 0 = 無）：**判斷「有沒有」請用 `e.valid()`，不要跟 0 比**（`types.h` L23）。
- `Vector3` 有三個 float 欄位 + `_w`；初始化 `Vector3 v{};` 後再填 `v.x/v.y/v.z`。

### 2.2 呼叫機制與**只能在 script fiber** 的限制

| 函式 | 簽名（`main.h` 原文） | 行號 | 限制 |
|---|---|---|---|
| `scriptRegister` | `void scriptRegister(HMODULE module, void (*main)())` | L19 | `main` 會以 fiber 形式在遊戲 script 更新執行緒上跑；必須無限迴圈、每輪 `scriptWait()` |
| `scriptWait` / `WAIT` | `void scriptWait(DWORD ms)` / `#define WAIT(ms) scriptWait(ms)` | L23–L24 | **只在 script 主 fiber 內合法**（L21–L22 原文） |
| `nativeInit` | `void nativeInit(uint64_t id)` | L29 | 「Natives are called by their 64-bit id (see natives.h). **Only from a script fiber.**」（L27–L28 原文） |
| `nativePush64` | `void nativePush64(uint64_t cell)` | L30 | 同上；一個 cell 一個 cell 推 |
| `nativeCall` | `uint64_t* nativeCall()` | L31 | 回傳**結果 cell 指標（最多 16 個）**；下一次 native 呼叫可能覆寫 → **立刻讀走** |
| `nativeExists` | `BOOL nativeExists(uint64_t id)` | L33 | id 是否存在於當前遊戲 → 建議開機自檢用 |
| `vh::invoke<R,A...>` | 模板，`nativecaller.h` L26–L40 | L27 | 就是上面三個的包裝；`R` 多大就 memcpy 多少 bytes |
| `vh::push<T>` | 模板，`nativecaller.h` L10–L24 | L10 | ≤8 bytes → 1 cell；16 bytes（`Entity`/`Vector3`）→ 2 cells |

> **不要做的事**：在 `DllMain`、keyboard handler（`keyboardHandlerRegister` 的回呼，`main.h` L41–L44）、或自己開的 `CreateThread` 執行緒裡呼叫任何 native / `WAIT` / `spawnPed`。`README.md` L141 也提醒：插件若自己開執行緒，必須在 `DLL_PROCESS_DETACH` 收掉。

### 2.3 native 名字怎麼寫

`natives.h` 是 `static inline` 包裝，放在 namespace 裡，所以呼叫寫成：

```cpp
#include "natives.h"     // 內含 main.h、types.h、nativecaller.h

Ped    me = PLAYER::PLAYER_PED_ID();              // L4902
Vector3 p = ENTITY::GET_ENTITY_COORDS(me, FALSE); // L990
```

---

## 3. §A 玩家自己（本地 ped / player index）

| Native（namespace::名稱） | id(hex) | C++ 簽名原文 | 信心 / 行號 | 建議用法 | 風險 |
|---|---|---|---|---|---|
| `PLAYER::PLAYER_PED_ID` | `0x6471F11FF69D8A77` | `Entity PLAYER_PED_ID()` | verified-medium L4902 | `Ped me = PLAYER::PLAYER_PED_ID();` 每幀取一次即可 | 回傳 16-byte 參照；載入中／死亡重生瞬間可能是全 0 → 用 `me.valid()` 擋 |
| `PLAYER::GET_PLAYER_INDEX` | `0x26A8372BB81C7A4F` | `int GET_PLAYER_INDEX()` | corroborated L4862 | `int meIdx = PLAYER::GET_PLAYER_INDEX();` | **`PLAYER_ID` 不存在（附錄 B）**，這是等價物；名稱僅 corroborated |
| `PLAYER::GET_PLAYER_PED` | `0x2DFE46C8D8A0DAA1` | `Entity GET_PLAYER_PED(int p0)` | corroborated L4866 | `Ped me = PLAYER::GET_PLAYER_PED(PLAYER::GET_PLAYER_INDEX());` | p0 = player index；非必要，`PLAYER_PED_ID` 已是 verified，v1 用後者 |
| `PLAYER::GET_PLAYERS_LAST_VEHICLE` | `0xF4F4E615D069188D` | `Entity GET_PLAYERS_LAST_VEHICLE()` | verified-medium L4860 | 只在 §F 討論；v1 不用 | 語意是「最後搭乘的載具」，不是「正在開的」；下車後仍會回傳 |
| `PLAYER::VI_GET_SECONDARY_PLAYER_PED` | `0xDA47D31E9BE29968` | `Entity VI_GET_SECONDARY_PLAYER_PED()` | verified-descriptive L4962 | 不需要 | 第二主角（故事模式切角）；v1 多人才會用到，先不用 |
| `PLAYER::VI_GET_PLAYER_CHARACTER_HASH` | `0x6BB683FC651CCE47` | `int VI_GET_PLAYER_CHARACTER_HASH(int p0)` | verified-descriptive L4958 | **不要**拿它當 model key | 回傳 `int` = 32-bit；model key 是 64-bit（見 §5） |

**不存在**（附錄 B 有完整清單）：`PLAYER_ID`、`GET_PLAYER_PED_SCRIPT_INDEX`。

---

## 4. §B 實體狀態讀取（位置／朝向／速度／血量／死活）

| Native | id(hex) | C++ 簽名原文 | 信心 / 行號 | 建議用法 | 風險 |
|---|---|---|---|---|---|
| `ENTITY::GET_ENTITY_COORDS` | `0x6C660BB25792A0F9` | `Vector3 GET_ENTITY_COORDS(Entity p0, BOOL p1)` | **verified-medium** L990 | `Vector3 p = ENTITY::GET_ENTITY_COORDS(me, FALSE);` | p1 語意未標註；官方 console 範例就是 `GET_ENTITY_COORDS me false`（`README.md` L105）→ **照用 `FALSE`**。z 是 root 還是腳底未驗證（做一次往返測試，§14 第 11 點） |
| `ENTITY::GET_ENTITY_HEADING` | `0x91D0AAF83DCF226A` | `float GET_ENTITY_HEADING(Entity p0)` | corroborated L994 | `float hRad = ENTITY::GET_ENTITY_HEADING(me);` | **單位是弧度**（`README.md` L193「Headings are radians」），但 `PROTOCOL.md` §2.4 要的是 0..360 度 → 插件負責換算。0 度方向／正負號未逐 native 驗證 |
| `ENTITY::GET_ENTITY_SPEED` | `0x5ACC207E04945AEF` | `float GET_ENTITY_SPEED(Entity p0)` | corroborated L1020 | `float mps = ENTITY::GET_ENTITY_SPEED(me);` | 單位推測 m/s（`PROTOCOL.md` §2.4 這樣假設）；是純水平速度還是含垂直未驗證 |
| `ENTITY::GET_ENTITY_HEALTH` | `0x158C3F087DC97878` | `int GET_ENTITY_HEALTH(Entity p0)` | **verified-high** L996 | `int hp = ENTITY::GET_ENTITY_HEALTH(me);` | 上限**不要假設 200**（本作有 6 個 vital，見 `VI_GET_PED_VITAL`）→ 用 `GET_ENTITY_MAX_HEALTH` 正規化 |
| `ENTITY::GET_ENTITY_MAX_HEALTH` | `0x92E8F3C3EA28A89F` | `int GET_ENTITY_MAX_HEALTH(Entity p0, BOOL p1)` | **verified-high** L1004 | `int maxHp = ENTITY::GET_ENTITY_MAX_HEALTH(me, FALSE);` | p1 語意未標註（是否含護甲？）；v1 就用 `FALSE`，並在 log 印出實測值 |
| `ENTITY::DOES_ENTITY_EXIST` | `0xD1F0E9882BD42914` | `BOOL DOES_ENTITY_EXIST(Entity p0)` | corroborated L966 | `if (!ENTITY::DOES_ENTITY_EXIST(ped)) { /* 重新生成 */ }` | **每幀必用的防護**；corroborated，但這是絕大多數插件的基本動作，風險低 |
| `ENTITY::IS_ENTITY_DEAD` | `0x18AFB44582A4E077` | `BOOL IS_ENTITY_DEAD(Entity p0)` | corroborated L1082 | `bool dead = ENTITY::IS_ENTITY_DEAD(me) != 0;` | 與 `GET_ENTITY_HEALTH(me) <= 0` 交叉判斷；單獨用哪個都可能漏（未驗證） |
| `PED::IS_PED_DEAD_OR_DYING` | `0x7736AFC7CCE82124` | `BOOL IS_PED_DEAD_OR_DYING(Entity p0, BOOL p1)` | corroborated L3531 | 可選，做死亡判斷的第二意見 | 第二個 BOOL 語意未知（GTA V 是 `p1` = 不管是否 dead 都算） |
| `ENTITY::IS_ENTITY_IN_AIR` | `0xB68DFF497791C813` | `BOOL IS_ENTITY_IN_AIR(Entity p0)` | corroborated L1084 | v1 可送 `flags.bit3 inAir = 0` 固定值 | 語意「在空中」對 ped 是否含跳躍未驗證 |
| `PED::IS_PED_ON_FOOT` | `0x4C80A64DFE011982` | `BOOL IS_PED_ON_FOOT(Entity p0)` | corroborated L3595 | 可選（`STATE.flags.bit2`） | 名稱 corroborated；與 `IS_PED_IN_ANY_VEHICLE` 互斥性未驗證 |
| `ENTITY::IS_ENTITY_ON_SCREEN` | `0x272487E09EC3EA2A` | `BOOL IS_ENTITY_ON_SCREEN(Entity p0)` | corroborated L1092 | 可選：省效能用（不在畫面就不更新？**不要**，遠端 ped 不在畫面也要同步位置） | 只讀不寫，風險低；但別拿它跳過位置同步 |
| `ENTITY::GET_ENTITY_HEIGHT_ABOVE_GROUND` | `0x5F709C16F2C4A451` | `float GET_ENTITY_HEIGHT_ABOVE_GROUND(Entity p0, BOOL p1)` | **verified-medium** L1000 | 健康檢查：`if (h < -2.0f) logLine("ped under ground");` | 第二參數未知；是「離地高度」不是絕對 z，不能拿來當地面 z |
| `PED::VI_GET_PED_VITAL` | `0x8A0D044446E8FB87` | `float VI_GET_PED_VITAL(Entity p0, int p1)` | verified-descriptive L3865 | v1 不用；v1.1 做血量細分時再研究 | 回傳 **float**，與 `GET_ENTITY_HEALTH` 的 int 是兩套；`p1` = vital index（0..5？哪個是血量未知） |
| `PED::VI_GET_PED_VITAL_MAX` | `0x9B2B5774602469A3` | `float VI_GET_PED_VITAL_MAX(Entity p0, int p1)` | verified-descriptive L3867 | 同上 | 同上；index 語意未知 |
| `MISC::GET_GAME_TIMER` | `0x582C0998B0981713` | `int GET_GAME_TIMER()` | **verified-high** L2472 | 插值時間戳：`int t = MISC::GET_GAME_TIMER();` | 單位是毫秒（GTA V 慣例）未逐項驗證；int 溢位週期未知 |
| `MISC::GET_FRAME_TIME` | `0xEB31C3C7A18DFDD6` | `float GET_FRAME_TIME()` | **verified-high** L2470 | 每幀 dt：`float dt = MISC::GET_FRAME_TIME();` | 單位是「秒」還是「毫秒」未驗證（GTA V 是秒）→ 先印出來看數量級 |

**照抄用：讀取本地狀態**

```cpp
struct SelfState {
    Vector3 pos{};        // 公尺，世界座標
    float   headingRad;   // 弧度（注意：PROTOCOL 要度）
    float   speedMps;
    int     health;
    int     maxHealth;
    uint64_t modelKey;    // 64-bit，見 §5
    bool    dead;
};

bool ReadSelfState(SelfState& s) {
    Ped me = PLAYER::PLAYER_PED_ID();                 // natives.h L4902
    if (!me.valid()) return false;                     // 載入中／重生瞬間
    if (!ENTITY::DOES_ENTITY_EXIST(me)) return false;  // natives.h L966
    s.pos       = ENTITY::GET_ENTITY_COORDS(me, FALSE);      // L990
    s.headingRad= ENTITY::GET_ENTITY_HEADING(me);            // L994
    s.speedMps  = ENTITY::GET_ENTITY_SPEED(me);              // L1020
    s.health    = ENTITY::GET_ENTITY_HEALTH(me);             // L996
    s.maxHealth = ENTITY::GET_ENTITY_MAX_HEALTH(me, FALSE);  // L1004
    s.dead      = ENTITY::IS_ENTITY_DEAD(me) != 0 || s.health <= 0;  // L1082
    s.modelKey  = GetEntityModelKeyU64(me);                  // §5，不要用 Hash 版
    return true;
}
```

---

## 5. §C 模型 key（**本文件最重要的一節**）

### 5.1 事實鏈（先看證據，再看程式碼）

1. `natives.h` L1006 宣告：`static inline Hash GET_ENTITY_MODEL(Entity p0)` → 回傳 `Hash`，而 `Hash` 是 `uint32_t`（`types.h` L10）。
2. `SPAWNING.md` §2 第 3 點（**L35** 原文）：「**Model keys are 64-bit.** `0xBF810` looks a model up by comparing the whole 8-byte key in a hash table, so a 32-bit hash is not a model. The player's key is `0x6B13B6B43F959856` *(SHVI)*. `natives.h` still types model parameters as the 32-bit `Hash`. The console keeps 64-bit keys whole (`GET_ENTITY_MODEL veh` shows one).」
3. `README.md` L107 的 console 實機輸出：`GET_ENTITY_MODEL veh -> $2 = 0x6B13B6B43F959856   (model keys are 64-bit)`。console 讀的就是 `nativeCall()` 的結果 cell → **cell 0 裡面是完整 8 bytes**。
4. `README.md` L193：「Model keys are 64-bit.」
5. `main.h` L73–L74（`spawnPed` 的說明）：「Model keys are the game's 64-bit keys (`GET_ENTITY_MODEL` in the console shows one), **not 32-bit hashes**.」

**結論**：資料（cell）本身是 64-bit；**只有 `natives.h` 的 C++ 回傳型別把它截成 32-bit**。截斷發生在包裝層，不在遊戲。

### 5.2 為什麼「不能直接用標頭的 32-bit 包裝」

`vh::invoke<Hash>` 的最後一步是（`nativecaller.h` L36）：

```cpp
std::memcpy(&out, ret, sizeof(R));   // R = Hash = 4 bytes
```

`ret` 是 `uint64_t*`，只複製 **4 bytes** → 高 32 bits 直接丟掉。以玩家 key 為例：

| | 值 |
|---|---|
| 真實 64-bit model key | `0x6B13B6B43F959856` |
| `ENTITY::GET_ENTITY_MODEL(me)` 拿到 | `0x3F959856`（只有低 32 bits，而且不是有效 model key） |
| 傳給 `spawnPed` 時隱式轉型成 `uint64_t` | `0x000000003F959856` → **錯的 key**，遊戲找不到模型 |

**最陰險的地方**：`Hash`(u32) → `uint64_t` 是隱式轉換，**編譯器不會警告**，`spawnPed` 只會回傳 `FALSE`，而你真的去查還要翻 `ViceHook.log`（`main.h` L74–L75）。

### 5.3 正確寫法（原始 cell 呼叫，完全照抄）

```cpp
// ===== 取完整 64-bit model key：唯一推薦的 raw 寫法 =====
// native id 0x6DEF2C9A2589560C = ENTITY::GET_ENTITY_MODEL（natives.h L1006）
static uint64_t GetEntityModelKeyU64(Entity e) {
    nativeInit(0x6DEF2C9A2589560Cull);   // main.h L29
    nativePush64(e.a);                    // Entity 第 1 個 cell（types.h L21–L26）
    nativePush64(e.b);                    // Entity 第 2 個 cell
    uint64_t* ret = nativeCall();         // main.h L31，結果 cells（最多 16 個）
    return ret[0];                        // 直接讀滿 8 bytes；立刻取，後面不要插別的 native 呼叫
}
```

### 5.4 `vh::invoke<uint64_t>(id, ped)` 可行嗎？——**可行，且與 5.3 等價**

依 `nativecaller.h` 逐行推導：

1. `vh::push(e)`（L10–L24）：`sizeof(Entity) == 16` → 走 L18–L23 分支：`memcpy(c, &e, 16)` → `nativePush64(c[0]); nativePush64(c[1]);` → **正好就是 `e.a`、`e.b` 兩個 cell**。
2. `vh::invoke<uint64_t>`（L26–L40）：`nativeInit(id)` → 推參數 → `uint64_t* ret = nativeCall()`。
3. `R = uint64_t`，不是 `void`、不是 `bool` → 走 L36 `std::memcpy(&out, ret, sizeof(uint64_t))` = **複製 8 bytes** = 完整 cell 0。

所以：

```cpp
uint64_t key = vh::invoke<uint64_t>(0x6DEF2C9A2589560Cull, e);   // 與 5.3 完全等價
```

**但有一個前提必須實測**：handler 真的把 64-bit 值寫進 cell 0（而不是只寫低位 4 bytes）。`README.md` L107 的 console 輸出已強力佐證，但請在第一次上機時做一次 raw/typed 比對（§5.4 的 `LogModelKeyProbe`）：raw 高 32 bits 應非 0，且低 32 bits 等於 `Hash` 版回傳值。

### 5.5 同一節的其他 model 相關 native

| Native | id(hex) | C++ 簽名原文 | 信心 / 行號 | 建議用法 | 風險 |
|---|---|---|---|---|---|
| `ENTITY::GET_ENTITY_MODEL` | `0x6DEF2C9A2589560C` | `Hash GET_ENTITY_MODEL(Entity p0)` | corroborated L1006 | **只用它的 raw u64 版**（5.3/5.4）；`Hash` 版只拿來做低 32 位比對 | 名稱 corroborated；**64-bit 語意有 §5.1 的實機證據**；32-bit 包裝會截斷 |
| `PED::VI_CREATE_PED_ASYNC` | `0x84FAC91ED5FE7B56` | `Any VI_CREATE_PED_ASYNC(Any p0, Vector3 p1, float p2, BOOL p3, BOOL p4, BOOL p5, Any p6, Any p7, int p8, BOOL p9, Entity p10, int p11)` | inferred-medium L3863 | **禁止直接呼叫**；它存在只是證明 model 參數是 `Any`（1 cell = 64-bit），不是 `Hash` | `SPAWNING.md` §1–§2：需要 task type token + pin + 正確 heap，錯了會弄壞 script heap 並延遲崩潰；v1 用 `spawnPed` |
| `VEHICLE::VI_CREATE_VEHICLE_ASYNC` | `0xE964952958DEF7B3` | `Any VI_CREATE_VEHICLE_ASYNC(Any p0, Any p1, Any p2, Any p3, Any p4, Any p5, Any p6, Any p7, Any p8, Any p9, Any p10, Any p11, Any p12, int p13)` | inferred-medium L7406 | **禁止直接呼叫**（理由同上） | 同上 |
| `STREAMING::HAS_MODEL_LOADED` | `0x622A2E49ED7C4747` | `BOOL HAS_MODEL_LOADED(Hash p0)` | corroborated L6008 | 可選：spawn 前檢查（注意參數是 `Hash`，不是 64-bit key → **可能本來就不能用**） | 參數型別是 `Hash`(32-bit)，與「model key 是 64-bit」矛盾 → 不要依賴它做判斷 |
| `STREAMING::REQUEST_MODEL` | `0x9DB903CF05D701C5` | `void REQUEST_MODEL(Hash p0, BOOL p1)` | corroborated L6058 | **不需要**（`SPAWNING.md` L136–L137：實測 model 不需要先 request，「it reported loaded」） | 同 `HAS_MODEL_LOADED` 的型別矛盾 |
| `STREAMING::SET_MODEL_AS_NO_LONGER_NEEDED` | `0xD742B065B5269106` | `void SET_MODEL_AS_NO_LONGER_NEEDED(Hash p0)` | corroborated L6068 | 不需要 | 同上 |
| `PED::_GET_NUM_FREE_SLOTS_IN_PED_POOL` | `0x356EA71DCEC88712` | `Hash _GET_NUM_FREE_SLOTS_IN_PED_POOL()` | **verified-high** L4595 | 可選：spawn 前若回傳 0 → 先不 spawn，避免 `spawnPed` 失敗 | 回傳型別 `Hash`(u32) 當數量用；名稱有 `_` 前綴但實機驗證過 |

**照抄用：開機自檢（把 §5 的假設一次驗掉）**

```cpp
static void LogModelKeyProbe(const char* tag, Entity e) {
    Hash typed     = ENTITY::GET_ENTITY_MODEL(e);                       // 32-bit 版（只該拿到低位）
    uint64_t raw   = GetEntityModelKeyU64(e);                           // 64-bit 版
    char buf[160];
    snprintf(buf, sizeof(buf),
             "%s model: typed=0x%08X raw=0x%016llX hi=0x%08X",
             tag, (unsigned)typed, (unsigned long long)raw, (unsigned)(raw >> 32));
    logLine(buf);
    // 預期：raw 的低 32 位 == typed；hi != 0（玩家應該是 0x6B13B6B4）
}
```

---

## 6. §D 生成遠端玩家 ped —— `spawnPed`（SDK 函式，**不是 native**）

### 6.1 它到底是什麼

`main.h` L71–L77（**原文**）：

```
// ---- Spawning -------------------------------------------------------------
// Creates an object, vehicle or ped and waits for it (a few frames): only from a script fiber, as it calls
// scriptWait. Model keys are the game's 64-bit keys (GET_ENTITY_MODEL in the console shows one), not 32-bit
// hashes. FALSE when the game refused it or this game build is unknown; ViceHook.log says why.
VH_API BOOL spawnObject(uint64_t modelKey, Vector3 pos, Object* out);
VH_API BOOL spawnVehicle(uint64_t modelKey, Vector3 pos, float heading, Vehicle* out);
VH_API BOOL spawnPed(uint64_t modelKey, Vector3 pos, float heading, Ped* out);
```

翻譯成實作要記住的三件事：

1. **不是 native**：它是 ViceHook.dll 匯出的 C 函式（`VH_API` = `extern "C" __declspec(dllimport)`，`main.h` L10–L14），對應實作在 ViceHook 的 `src/spawn.cpp`（`SPAWNING.md` L142）。所以你**不會**用 `nativeInit/nativeCall` 呼叫它，直接 `spawnPed(...)`。
2. **它會等好幾幀**：內部呼叫 `scriptWait`，遊戲是非同步建立實體（`SPAWNING.md` §1「There is no CREATE_PED」，L14），完成約需 **200 ms**（`SPAWNING.md` L65）。
3. **失敗回傳 `FALSE`**：原因可能是遊戲拒絕、或這個 game build 不認得；詳細原因在 `ViceHook.log`（`main.h` L74–L75）。

### 6.2 前置條件與副作用（照這個順序檢查）

| 檢查項 | 說明 | 出處 |
|---|---|---|
| 只能在 **script 主 fiber** 內呼叫 | 因為它會 `scriptWait`；`WAIT` 只在 fiber 合法 | `main.h` L21–L22、L72–L73 |
| `modelKey` 必須是 **64-bit** | 32-bit hash 不是 key；要先用 §5 的 raw 方式取 | `main.h` L73–L74；`SPAWNING.md` L35 |
| `modelKey != 0` | 0 = 沒有模型 | 由 `types.h` L22–L23「All zero means none」類推（key 本身為 0 不是有效模型） |
| 遊戲 build 認得 | `getGameVersion() == 1794606036`（`main.h` L80–L81）；不認得時 `spawnPed` 回 `FALSE` | `main.h` L74–L75 |
| 會阻塞自己的 fiber 數幀 | 期間你的 tick 不會跑（別人的 plugin 照常） | `main.h` L72–L73；`SPAWNING.md` L65 |
| 一次只生成一個 | 不要在同一輪 tick 連丟多個 `spawnPed`；用狀態機＋冷卻（建議 2 秒） | 由「等好幾幀」推得 |
| `out` 只在成功時有意義 | 先 `Ped out{};`，回 `TRUE` 且 `out.valid()` 才採用 | `types.h` L23 |

### 6.3 官方 spawn 研究摘要（`SPAWNING.md`，只摘跟呼叫端有關的）

- GTA VI **沒有同步式 `CREATE_PED`**（L14）；實體走 async native，回傳的是「task」不是實體（L16）。
- 直接呼叫 `VI_CREATE_PED_ASYNC` 會踩三件事：task type token 屬於呼叫中程式（L33）、task 是 weak handle 會被回收（L34）、model key 必須 64-bit（L35）；錯了會**延遲崩潰**（L157–L159）。
- ViceHook 的 `spawnPed` 已經把這整套（找 token → 建 task → pin → 等 status 5 → 取 `+0x28` 的 entity）包好了（L130–L150）。
- 實測：ped 生成成功（test 9，L143–L146），位置與請求一致。
- 前置不需要 `REQUEST_MODEL`（L136–L137）。

### 6.4 照抄用的生成函式

```cpp
// 回傳 valid() 的 Ped 代表成功；失敗回傳空 Ped。
// 注意：只能在 script 主 fiber（scriptRegister 的 main）裡呼叫。
static Ped SpawnRemotePed(uint64_t modelKey, Vector3 pos, float headingRad) {
    Ped out{};
    if (modelKey == 0) { logLine("spawnPed: modelKey == 0"); return out; }
    if (getGameVersion() != 1794606036u) {              // main.h L81
        logLine("spawnPed: unknown game build");
        return out;
    }
    BOOL ok = spawnPed(modelKey, pos, headingRad, &out); // main.h L77
    if (!ok || !out.valid()) {
        logLine("spawnPed failed (see ViceHook.log for why)");   // main.h L74–L75
        return Ped{};
    }
    ENTITY::SET_ENTITY_AS_MISSION_ENTITY(out, TRUE, TRUE); // natives.h L1134，避免被當一般路人回收
    ENTITY::SET_ENTITY_INVINCIBLE(out, TRUE);              // natives.h L1162
    PED::SET_BLOCKING_OF_NON_TEMPORARY_EVENTS(out, TRUE);  // natives.h L3681
    return out;
}
```

**風險**：
- `heading` 參數沒有文件說明單位；整份 SDK 都說 heading 是**弧度**（`README.md` L193）→ 傳弧度。**第一次上機一定要驗**（§15 第 3 點）。
- 生成位置若離本地玩家太遠（超出 streaming 範圍），遊戲可能拒絕或生成失敗 —— 未在文件中找到保證。建議：遠端 ped 第一次生成前，先把位置夾在你的附近（例如 30 m 內）或先 `SET_ENTITY_COORDS` 到附近再逐步插值追上。

---

## 7. §E 每幀驅動遠端 ped（位置／朝向／狀態）

| Native | id(hex) | C++ 簽名原文 | 信心 / 行號 | 建議用法 | 風險 |
|---|---|---|---|---|---|
| `ENTITY::SET_ENTITY_COORDS` | `0xF9F5FD94F97BC258` | `void SET_ENTITY_COORDS(Entity p0, Vector3 p1, BOOL p2, BOOL p3, BOOL p4, BOOL p5, float p6)` | **verified-medium** L1150 | `ENTITY::SET_ENTITY_COORDS(ped, pos, FALSE, FALSE, FALSE, FALSE, -1.0f);` — **參數形狀照抄官方 console 範例**（`README.md` L106） | 4 個 BOOL + 1 個 float 語意未標註（GTA V 是 xAxis/yAxis/zAxis/clearArea）；**不要改動這些值**，尤其 `-1.0f` 沒有文件說明 |
| `ENTITY::SET_ENTITY_COORDS_NO_OFFSET` | `0x53E25C7ADC65CCAE` | `void SET_ENTITY_COORDS_NO_OFFSET(Entity p0, Vector3 p1, BOOL p2, BOOL p3, BOOL p4, float p5)` | corroborated L1152 | **v1 不用** | 與上者的差異（是否套用 entity 的內部位移）只存在於 GTA V 文件知識，本作未驗證；且沒有官方範例，參數還少一個 BOOL、多一個 float |
| `ENTITY::SET_ENTITY_HEADING` | `0xBA3B9AE430D463F9` | `void SET_ENTITY_HEADING(Entity p0, float p1)` | corroborated L1158 | `ENTITY::SET_ENTITY_HEADING(ped, headingRad);` | **弧度**；與 `GET_ENTITY_HEADING` 是否同一 0 點／正負方向未逐項驗證（做 §15 第 3 點） |
| `ENTITY::SET_ENTITY_INVINCIBLE` | `0x3BD903475A3C78C9` | `void SET_ENTITY_INVINCIBLE(Entity p0, BOOL p1)` | **verified-medium** L1162 | 每幀重套 `TRUE`（遊戲自己的 script 會把狀態設回去，`README.md` L86） | 只防傷害，不防物理推擠／被車撞飛 |
| `PED::SET_BLOCKING_OF_NON_TEMPORARY_EVENTS` | `0x9268240B607556B2` | `void SET_BLOCKING_OF_NON_TEMPORARY_EVENTS(Entity p0, BOOL p1)` | corroborated L3681 | 每幀重套 `TRUE`（避免遠端 ped 因為槍聲／爆炸自己跑走） | 名稱 corroborated；副作用（是否讓 ped 完全被動）未在文件說明 |
| `ENTITY::SET_ENTITY_COLLISION` | `0xF6BAC47309907DF6` | `void SET_ENTITY_COLLISION(Entity p0, BOOL p1, BOOL p2, BOOL p3)` | corroborated L1146 | **v1 不要關碰撞**；只在除錯時短暫關 | 關掉後 ped 會穿地／穿牆，且三個 BOOL 語意未知 |
| `ENTITY::SET_ENTITY_VISIBLE` | `0x37B27ED0E86B4B03` | `void SET_ENTITY_VISIBLE(Entity p0, BOOL p1)` | corroborated L1194 | 可選：玩家離開時把殘留 ped 藏起來 | 隱形不等於刪除；ped 還是存在 |
| `PED::SET_PED_MAX_HEALTH` | `0xB0CBE62C0A09C873` | `void SET_PED_MAX_HEALTH(Entity p0, int p1)` | corroborated L3785 | v1 不寫血量（見 §13） | int 單位是否 200 制未驗證；與 `SET_ENTITY_MAX_HEALTH` 的差別未知 |
| `ENTITY::SET_ENTITY_MAX_HEALTH` | `0x7A68274AE9918309` | `void SET_ENTITY_MAX_HEALTH(Entity p0, int p1)` | corroborated L1172 | 同上 | 同上 |
| `ENTITY::SET_ENTITY_HEALTH` | `0x742054EA53D89812` | `void SET_ENTITY_HEALTH(Entity p0, int p1, Entity p2, BOOL p3, BOOL p4)` | verified-medium L1160 | **v1 不呼叫** | 名稱 verified，但 3 個額外參數（Entity + 2 BOOL）語意完全未知；猜錯可能把血量設成 0 或觸發死亡流程 |
| `PED::VI_SET_PED_VITAL` | `0xC3357AF4A6E5DEC9` | `void VI_SET_PED_VITAL(Entity p0, float p1, int p2)` | verified-descriptive L3871 | v1 不呼叫 | `p2` = vital index 未知；float 值域未知 |
| `PED::SET_PED_RELATIONSHIP_GROUP_HASH` | `0x7D62226D37F58B53` | `void SET_PED_RELATIONSHIP_GROUP_HASH(Entity p0, Hash p1)` | corroborated L3801 | **v1 不做**；v1.1 再用「讀本地玩家群組 hash 套上去」的招（下一個 native） | p1 必須是**有效**關係群組 hash；硬編碼猜一個值可能讓全部 AI 行為壞掉 |
| `PED::GET_PED_RELATIONSHIP_GROUP_HASH` | `0x9D26A0FB82422FB7` | `Hash GET_PED_RELATIONSHIP_GROUP_HASH(Entity p0)` | corroborated L3487 | v1.1：`SET_PED_RELATIONSHIP_GROUP_HASH(remote, GET_PED_RELATIONSHIP_GROUP_HASH(me))`，不自己猜 hash | 回傳 32-bit hash 是正確型別（關係群組 hash 本來就是 32-bit） |
| `PED::GET_PED_RELATIONSHIP_GROUP_DEFAULT_HASH` | `0xE84E1C71BD022F0F` | `Hash GET_PED_RELATIONSHIP_GROUP_DEFAULT_HASH(Entity p0)` | corroborated L3485 | v1.1 參考用 | 「default」是否是玩家預設群組未驗證 |
| `TASK::TASK_TURN_PED_TO_FACE_ENTITY` | `0xEEACAC53A52DC2BF` | `void TASK_TURN_PED_TO_FACE_ENTITY(Entity p0, Entity p1, int p2, float p3, float p4, float p5)` | corroborated L6460 | **v1 不用**（用 `SET_ENTITY_HEADING` 就好） | 6 個參數，一半語意未知；TASK 系列每幀重下會造成動畫抖動／搶 AI 控制權 |
| `PED::SET_PED_DESIRED_HEADING` | `0xD557018F55A58131` | `void SET_PED_DESIRED_HEADING(Entity p0, float p1)` | corroborated L3763 | v1 不用 | 「desired」（AI 想轉去的方向）不是立即朝向；每幀覆寫效果未驗證 |
| `PED::SET_PED_CAN_RAGDOLL` | `0xA95AB1D54ED7C88F` | `void SET_PED_CAN_RAGDOLL(Entity p0, BOOL p1)` | corroborated L3737 | v1.1 可選：避免遠端 ped 被打到時布娃娃亂倒（`FALSE` = 關掉 ragdoll） | 名稱 corroborated；關掉 ragdoll 可能讓死亡動畫異常 |
| `ENTITY::SET_ENTITY_AS_MISSION_ENTITY` | `0xF7D1A79123E63D77` | `void SET_ENTITY_AS_MISSION_ENTITY(Entity p0, BOOL p1, BOOL p2)` | corroborated L1134 | **spawn 後立刻呼叫**（§6.4 已示範） | p1/p2 語意未知；GTA V 是 `p1=dynamic, p2=pinned`。v1 用 `TRUE, TRUE`，與 `spawnPed` 生成物最相容 |
| `ENTITY::IS_ENTITY_A_MISSION_ENTITY` | `0xB24B442EEC7E6F09` | `BOOL IS_ENTITY_A_MISSION_ENTITY(Entity p0)` | corroborated L1076 | 除錯：確認上面的呼叫有生效 | 只讀；不影響遊戲 |

**照抄用：每幀 tick（骨架，可直接改）**

```cpp
struct Peer {
    uint32_t playerId = 0;
    uint64_t modelKey = 0;
    Ped      ped{};                 // 空 = 還沒生成
    Vector3  target{};              // 最新快照位置
    Vector3  display{};             // 插值後的位置（給 SET_ENTITY_COORDS）
    float    headingRad = 0.0f;
    uint64_t lastSpawnTry = 0;      // GetTickCount64()
    bool     wantAlive = false;
};

// 只在 script 主 fiber 的迴圈裡呼叫（每幀一次）
void TickPeer(Peer& p, float dt) {
    if (!p.wantAlive) return;

    // 1) 插值（不呼叫 native）
    float k = 1.0f - expf(-dt / 0.12f);            // PROTOCOL.md §4: tau = 0.12s
    p.display.x += (p.target.x - p.display.x) * k;
    p.display.y += (p.target.y - p.display.y) * k;
    p.display.z += (p.target.z - p.display.z) * k;

    // 2) ped 不見了 → 用狀態機重生成（冷卻 2 秒，因為 spawnPed 會卡好幾幀）
    if (!p.ped.valid() || !ENTITY::DOES_ENTITY_EXIST(p.ped)) {    // natives.h L966
        p.ped = Ped{};
        uint64_t now = GetTickCount64();
        if (now - p.lastSpawnTry < 2000) return;
        p.lastSpawnTry = now;
        p.ped = SpawnRemotePed(p.modelKey, p.display, p.headingRad);  // §6.4
        return;
    }

    // 3) 驅動：位置 + 朝向；狀態類每幀重套（README.md L86）
    ENTITY::SET_ENTITY_COORDS(p.ped, p.display,
                              FALSE, FALSE, FALSE, FALSE, -1.0f);  // natives.h L1150（照抄官方範例形狀）
    ENTITY::SET_ENTITY_HEADING(p.ped, p.headingRad);                 // natives.h L1158（弧度）
    ENTITY::SET_ENTITY_INVINCIBLE(p.ped, TRUE);                      // natives.h L1162
    PED::SET_BLOCKING_OF_NON_TEMPORARY_EVENTS(p.ped, TRUE);          // natives.h L3681
}
```

**每幀成本**：每個 peer 4 個 native。20 Hz 快照 × 17 人上限（`PROTOCOL.md` §3）= 每幀最多約 68 次呼叫；native 呼叫很便宜，但**先量測再加人**。

---

## 8. §F 載具（**v1 全部關閉**）

| Native | id(hex) | C++ 簽名原文 | 信心 / 行號 | 建議用法 | 風險 |
|---|---|---|---|---|---|
| `PED::GET_VEHICLE_PED_IS_USING` | `0xE5D157829F6B52FE` | `Entity GET_VEHICLE_PED_IS_USING(Entity p0, BOOL p1)` | corroborated L3505 | v1 不呼叫；`PROTOCOL.md` 的 `vehicleModelKey` 先送 `0` | **參數比 GTA V 多一個 BOOL**（GTA V 只有 ped）；p1 語意未知 |
| `PED::IS_PED_IN_ANY_VEHICLE` | `0xE2DA35F466854298` | `BOOL IS_PED_IN_ANY_VEHICLE(Entity p0, BOOL p1, BOOL p2, BOOL p3)` | corroborated L3571 | v1 不呼叫；`STATE.flags.bit0 inVehicle` 先固定 `0` | GTA V 只有 2 個參數（ped, atGetIn），這裡 **4 個**；多出來的 BOOL 未知 |
| `PED::IS_PED_IN_VEHICLE` | `0xD86446245C11B5F8` | `BOOL IS_PED_IN_VEHICLE(Entity p0, Entity p1, BOOL p2, BOOL p3, BOOL p4)` | corroborated L3581 | v1 不呼叫 | GTA V 3 個參數，這裡 **5 個** |
| `PED::SET_PED_INTO_VEHICLE` | `0x61E3F9C208A4F29D` | `void SET_PED_INTO_VEHICLE(Entity p0, Entity p1, int p2)` | corroborated L3775 | v1 不呼叫 | 三個參數與 GTA V 一致（ped, vehicle, seatIndex）→ 是這組裡**唯一形狀對得上的**，v1.1 可先試它 |
| `VEHICLE::DELETE_VEHICLE` | `0x73B58F071DF56F62` | `void DELETE_VEHICLE(Any p0)` | corroborated L7036 | v1 不呼叫（沒有載具就不需要） | `Any` = 單 cell，與 `Entity`(2 cells) 不同 → 見 §11.1 的指標問題 |

**為什麼 v1 關閉**：
1. 這 5 個全部只有 `corroborated`，且 4 個的參數數量與 GTA V 對不上 → 語意不明。
2. `spawnVehicle`（`main.h` L76）本體可用（`README.md` L88 實測過），但**位置同步**要處理座位、車門、載具生成失敗、玩家上下車時機，v1 沒必要。
3. 協定已在 `PROTOCOL.md` §2.4（`STATE`）與 §2.5（`PEER`）定義 `vehicleModelKey` 欄位 → 步行時送 `0`，欄位不會浪費。

---

## 9. §G 畫面投影 / 名牌（**v1 關閉**）

### 9.1 `GET_SCREEN_COORD_FROM_WORLD_COORD(Vector3, Any, Any)` 的兩個 `Any` 是什麼？

**結論：無法證實，v1 不要用。** 證據如下：

| 線索 | 內容 | 判讀 |
|---|---|---|
| 標頭 | `BOOL GET_SCREEN_COORD_FROM_WORLD_COORD(Vector3 p0, Any p1, Any p2)`（L1684），`Any` = 未知（`README.md` L201：「Argument meanings marked `Any` are unknown」） | 沒有任何註解說明 p1/p2 |
| `SPAWNING.md` | 全文沒有提到這個 native | 無線索 |
| `README.md` L112–L114 | console 支援 `&0`…`&7` 的 zeroed buffer，「for natives that write through a pointer」，呼叫後會顯示 buffer 內容 | **證明「傳指標」這個用法存在**，但那是 console 對所有 native 的通用機制 |
| `README.md` L108 | 官方範例 `GET_GROUND_Z_AND_NORMAL_FOR_3D_COORD here &0 &1` — 同一個 `(Vector3, Any, Any)` 形狀 | **間接佐證** p1/p2 很可能是輸出指標 |

→ 最可能是「兩個 float 輸出指標（screenX, screenY）+ 回傳 BOOL 表示成功」，但**型別（float？double？8-byte cell？）、順序、座標範圍（0..1 或像素）全部沒有證據**。寫錯會覆寫 4～16 bytes 的堆疊 → 記憶體損毀。ViceHook 的 native 呼叫有防護（`README.md` L247：「a fault is caught, logged once per native, and returns zeros」），但那是攔 AV，**防不了「寫進合法但錯的位址」**。

### 9.2 若日後要驗證，寫法長這樣（**v1 不要放進正式流程**）

```cpp
// 未驗證！p1/p2 假設是兩個 float 輸出指標（同一個行程，位址直接傳）
static bool WorldToScreenProbe(const Vector3& world, float* outX, float* outY) {
    *outX = 0.0f;
    *outY = 0.0f;
    BOOL ok = GRAPHICS::GET_SCREEN_COORD_FROM_WORLD_COORD(      // natives.h L1684
        world,
        (Any)reinterpret_cast<uintptr_t>(outX),                 // 同行程位址空間 → 直接傳位址
        (Any)reinterpret_cast<uintptr_t>(outY));
    return ok != 0;
}
```

驗證步驟（console，2 分鐘）：站在一個已知目標前，下 `GET_SCREEN_COORD_FROM_WORLD_COORD here &0 &1`，看 `ViceConsole.log` 裡 `&0`/`&1` 的值：
- 若是 0..1 的兩個小數 → 推測成立（但順序仍要確認）。
- 若是像素座標或看起來像雜訊 → 換緩衝大小/型別再試。
- 若 `&0`/`&1` 完全沒變 → 它不是輸出指標（或需要別的型別）。

### 9.3 替代方案（不用 `Any`，但仍是 corroborated）

| Native | id(hex) | C++ 簽名原文 | 信心 / 行號 | 建議用法 | 風險 |
|---|---|---|---|---|---|
| `CAM::GET_GAMEPLAY_CAM_COORD` | `0xF467A691A6ACDFDF` | `Vector3 GET_GAMEPLAY_CAM_COORD()` | corroborated L544 | v1.1 手動投影：相機位置 | 相機座標系（是否含震動/縮放）未驗證 |
| `CAM::GET_GAMEPLAY_CAM_ROT` | `0xA7D6A859FDAD2D4A` | `Vector3 GET_GAMEPLAY_CAM_ROT(int p0)` | corroborated L552 | v1.1 手動投影：相機角度 | **單位是度還是弧度未知**；`p0`（rotation order）語意未知 |
| `CAM::GET_GAMEPLAY_CAM_FOV` | `0x311391AF095691A5` | `float GET_GAMEPLAY_CAM_FOV()` | corroborated L546 | v1.1 手動投影：視野角 | 水平或垂直 FOV 未知 |
| `GRAPHICS::_GET_ASPECT_RATIO` | `0xF9F0FE6C20641BA6` | `float _GET_ASPECT_RATIO()` | **verified-medium** L1942 | v1.1 手動投影：長寬比 | 名稱以 `_` 開頭但實機驗證過 |
| `ENTITY::VI_GET_ENTITY_BONE_POSITION_PACKED` | `0x27306B56B7FA2D4E` | `Vector3 VI_GET_ENTITY_BONE_POSITION_PACKED(Entity p0, int p1)` | verified-descriptive L1206 | v1.1 名牌錨點（頭頂） | **`p1` = bone index，哪個是頭未知**；`PACKED` 的座標語意未驗證 |
| `GRAPHICS::GET_SCREEN_COORD_FROM_WORLD_COORD` | `0x3374F13934AF2850` | `BOOL GET_SCREEN_COORD_FROM_WORLD_COORD(Vector3 p0, Any p1, Any p2)` | corroborated L1684 | **v1 不用**（見 9.1） | `Any p1/p2` 語意未知 → 可能寫壞記憶體 |

**v1 的替代做法**：不要做畫面名牌。要顯示隊友資訊就用純 2D 疊字（`main.h` L58–L60 的 `drawRect` / `drawText`，座標 0..1 視窗比例），例如右上角列出「playerId / 距離 / 血量」。`main.h` L54–L55 也說明 GTA VI **沒有 script 繪圖 native**（`README.md` L195 同義），ViceHook 的 overlay 就是唯一畫布，要吃 3D→2D 就得先解決投影問題。

---

## 10. §H 地面高度（避免遠端 ped 沉到地底）

| Native | id(hex) | C++ 簽名原文 | 信心 / 行號 | 建議用法 | 風險 |
|---|---|---|---|---|---|
| `MISC::GET_GROUND_Z_AND_NORMAL_FOR_3D_COORD` | `0x9CE61954D5D63565` | `BOOL GET_GROUND_Z_AND_NORMAL_FOR_3D_COORD(Vector3 p0, Any p1, Any p2)` | corroborated L2474 | v1 不用；v1.1 用官方 console 範例的形狀（`README.md` L108：`here &0 &1`）驗證後再用 | 兩個 `Any` 是輸出指標（有官方 console 範例佐證），但**哪個 buffer 是 z、型別是不是 float 未驗證** |
| `ENTITY::PLACE_ENTITY_ON_GROUND_PROPERLY` | `0x6188D2D66A786EC4` | `BOOL PLACE_ENTITY_ON_GROUND_PROPERLY(Entity p0, BOOL p1)` | corroborated L1116 | v1 不用；只在偵測到穿地（`GET_ENTITY_HEIGHT_ABOVE_GROUND` < -2）時呼叫一次 | 每幀呼叫可能讓 ped 黏地／抖動；BOOL 語意未知 |
| `MISC::_GET_GROUND_Z_AND_MATERIAL_FOR_3D_COORD` | `0x004F7197441A49C1` | `BOOL _GET_GROUND_Z_AND_MATERIAL_FOR_3D_COORD(Vector3 p0, int p1, int p2, Any p3, Entity p4)` | **guide** L2778 | **不要用** | `guide` 名稱完全未驗證 |
| （`GET_GROUND_Z_FOR_3D_COORD`） | — | — | — | **不存在**（附錄 B） | 不要去找這個名字 |

**v1 策略**：不做地面貼合。
- `spawnPed` 生成時遊戲自己會處理落地（`SPAWNING.md` L146：ped spawned at the requested position）。
- `GET_ENTITY_HEIGHT_ABOVE_GROUND`（§4，verified-medium L1000）每 2 秒做一次健康檢查，`< -2.0f` 就 log 一次，不要自動修。

---

## 11. §I 刪除與清理（**v1 先不刪**）

### 11.1 標頭裡有一個很不對稱的地方

| 這一組的參數 | 型別 |
|---|---|
| `DELETE_PED`、`DELETE_ENTITY`、`DELETE_VEHICLE`、`SET_ENTITY_AS_NO_LONGER_NEEDED`、`SET_PED_AS_NO_LONGER_NEEDED`、`SET_VEHICLE_AS_NO_LONGER_NEEDED`、`SET_OBJECT_AS_NO_LONGER_NEEDED` | **`Any p0`（1 個 cell）** |
| 其他所有吃 entity 的 native（`GET_ENTITY_COORDS`、`SET_ENTITY_COORDS`、`SET_ENTITY_AS_MISSION_ENTITY`…） | **`Entity`（2 個 cell）** |

一個 16-byte 的 `Entity` 塞不進 1 個 cell。**強烈推測（未驗證）**：這些函式的 `p0` 是「**指向 16-byte entity 參照的指標**」，native 會把參照清零（跟 GTA V 的 `DELETE_PED(Ped*)` 一致）。三個間接證據：

1. 整組 delete/no-longer-needed 清一色是 `Any`，而其他 entity 參數清一色是 `Entity` → 型別差異是刻意保留的。
2. GTA V 的同名 native 全部是指標參數（`Entity*` / `Ped*`）——這個 SDK 刻意模仿 Script Hook V（`main.h` L3–L4）。
3. `README.md` L112–L114 證實 console 有一套 `&0`…`&7` 指標 buffer 機制 → 這個 VM 支援「傳同行程位址」的參數。

### 11.2 建議的清理順序（依 GTA V 慣例 + 上面的推論，**未在本機驗證**）

```
1. SET_ENTITY_AS_MISSION_ENTITY(ped, TRUE, TRUE)   // natives.h L1134，先取得所有權
2. DELETE_PED(&ped)  或 DELETE_ENTITY(&ped)        // 傳「參照的位址」，native 把參照清零
3. ped = {}                                        // 自己也要清
4. 檢查 DOES_ENTITY_EXIST(ped) == FALSE             // 驗收
```

```cpp
// 未驗證：p0 假設為「指向 16-byte Entity 的指標」（見 11.1）
// 回傳 true = 參照被清零（假設成立）；false = 沒清掉（假設錯了，記 log）
static bool TryDeletePed(Ped& ped) {
    if (!ped.valid()) return true;
    ENTITY::SET_ENTITY_AS_MISSION_ENTITY(ped, TRUE, TRUE);     // natives.h L1134
    nativeInit(0x066C9A3A33F10EBFull);                          // PED::DELETE_PED, natives.h L3389
    nativePush64((uint64_t)reinterpret_cast<uintptr_t>(&ped));  // 傳位址，不是值
    nativeCall();
    return !ped.valid();
}
```

**如果假設錯了會怎樣**：native 把 `p0` 當成 entity 值 → 只看到 8 bytes 的垃圾 → 找不到實體 → **通常無事發生**（不是崩潰）。真正危險的是反過來：如果它其實要值而你傳了位址，才會出事。所以第一次測試請在**不怕壞的存檔**上做（`SPAWNING.md` L158–L159 也是同樣警告）。

### 11.3 同一組的其他函式

| Native | id(hex) | C++ 簽名原文 | 信心 / 行號 | 建議用法 | 風險 |
|---|---|---|---|---|---|
| `PED::DELETE_PED` | `0x066C9A3A33F10EBF` | `void DELETE_PED(Any p0)` | corroborated L3389 | v1 不呼叫（見 11.2） | `Any` p0 → 指標/值未定 |
| `ENTITY::DELETE_ENTITY` | `0x42E65B68B32C7387` | `void DELETE_ENTITY(Any p0)` | corroborated L960 | v1 不呼叫 | 同上 |
| `ENTITY::SET_ENTITY_AS_NO_LONGER_NEEDED` | `0xE9D4698BB68E2D07` | `void SET_ENTITY_AS_NO_LONGER_NEEDED(Any p0)` | corroborated L1136 | 可選：不想碰 DELETE 時的「軟清理」 | `Any` p0；效果（實體是否真的消失）未驗證 |
| `ENTITY::SET_PED_AS_NO_LONGER_NEEDED` | `0xC9AB631CDA6A22BD` | `void SET_PED_AS_NO_LONGER_NEEDED(Any p0)` | corroborated L1198 | 同上 | **注意它在 `ENTITY` namespace，不在 `PED`**（行號 1198 < 1560） |
| `ENTITY::SET_VEHICLE_AS_NO_LONGER_NEEDED` | `0xBE729DC69D64058B` | `void SET_VEHICLE_AS_NO_LONGER_NEEDED(Any p0)` | corroborated L1200 | v1 不用 | **也在 `ENTITY` namespace** |
| `ENTITY::SET_OBJECT_AS_NO_LONGER_NEEDED` | `0xA45A5C19C51DD214` | `void SET_OBJECT_AS_NO_LONGER_NEEDED(Any p0)` | corroborated L1196 | 不需要 | **也在 `ENTITY` namespace** |

**v1 的實務策略（不刪也不漏）**：玩家離線時不要刪 ped，改成「無害化」：

```cpp
// 離線處理（v1）：不刪，只讓它不干擾、不動
ENTITY::SET_ENTITY_INVINCIBLE(p.ped, TRUE);                 // natives.h L1162
ENTITY::SET_BLOCKING_OF_NON_TEMPORARY_EVENTS(p.ped, TRUE);  // natives.h L3681（PED namespace）
ENTITY::SET_ENTITY_VISIBLE(p.ped, FALSE);                   // natives.h L1194
// 停止驅動；ped 會留在原地當路人。重連時代號不變 → 直接重用。
```

---

## 12. §J 「v1 最小可用集合」— 只列必要且信心足夠的

### 12.1 核心（不給就不能動）

| # | 用途 | native / SDK | 信心 | natives.h 行 |
|---|---|---|---|---|
| 1 | 取得本地 ped | `PLAYER::PLAYER_PED_ID` | verified-medium | L4902 |
| 2 | 讀位置 | `ENTITY::GET_ENTITY_COORDS` | verified-medium | L990 |
| 3 | 讀血量 | `ENTITY::GET_ENTITY_HEALTH` | verified-high | L996 |
| 4 | 血量正規化上限 | `ENTITY::GET_ENTITY_MAX_HEALTH` | verified-high | L1004 |
| 5 | 取 64-bit model key | `ENTITY::GET_ENTITY_MODEL` + **raw u64**（§5.3/5.4） | corroborated（64-bit 有實機佐證） | L1006 |
| 6 | 讀朝向 | `ENTITY::GET_ENTITY_HEADING` | corroborated | L994 |
| 7 | 設位置（每幀） | `ENTITY::SET_ENTITY_COORDS` | verified-medium | L1150 |
| 8 | 設朝向（每幀） | `ENTITY::SET_ENTITY_HEADING` | corroborated | L1158 |
| 9 | 遠端 ped 不被打死 | `ENTITY::SET_ENTITY_INVINCIBLE` | verified-medium | L1162 |
| 10 | 實體存在檢查（每幀） | `ENTITY::DOES_ENTITY_EXIST` | corroborated | L966 |
| 11 | 死亡判斷 | `ENTITY::IS_ENTITY_DEAD`（可與 `health <= 0` 交叉） | corroborated | L1082 |
| 12 | **生成遠端 ped** | `spawnPed(modelKey, pos, headingRad, &out)` — **SDK 函式** | 官方實測：peds 以 `spawnPed` 的同一串呼叫驗證過（`README.md` L88–L89） | main.h L77 |
| 13 | 讓出 frame | `WAIT(0)` / `scriptWait(0)` — SDK | 文件保證 | main.h L23–L24 |

### 12.2 強烈建議（成本低、風險低、少踩很多坑）

| # | 用途 | native / SDK | 信心 | 行號 |
|---|---|---|---|---|
| 14 | spawn 後標記所有權 | `ENTITY::SET_ENTITY_AS_MISSION_ENTITY` | corroborated | L1134 |
| 15 | 遠端 ped 不受事件干擾 | `PED::SET_BLOCKING_OF_NON_TEMPORARY_EVENTS` | corroborated | L3681 |
| 16 | 開機自檢 id 是否存在 | `nativeExists(id)` — SDK | 文件保證 | main.h L33 |
| 17 | 除錯輸出 | `logLine(text)` — SDK | 文件保證 | main.h L85 |
| 18 | 檢查 build | `getGameVersion()` — SDK | 文件保證 | main.h L81 |
| 19 | 時間戳（插值 dt） | `MISC::GET_GAME_TIMER` / `MISC::GET_FRAME_TIME` | verified-high | L2472 / L2470 |
| 20 | spawn 前容量檢查（可選） | `PED::_GET_NUM_FREE_SLOTS_IN_PED_POOL` | verified-high | L4595 |

### 12.3 首日流程建議（照這個順序做，逐項驗證）

1. plugin 載入 → `logLine` 印 `getGameVersion()`、`getHookVersion()`、`nativeExists` 檢查 #1–#11 的 id。
2. 印 `PLAYER_PED_ID`、`GET_ENTITY_COORDS(me, FALSE)`、`GET_ENTITY_HEADING(me)`、`GET_ENTITY_HEALTH(me)`、`GET_ENTITY_MAX_HEALTH(me, FALSE)` → 跟 console 對照（§15）。
3. 印 **raw u64 model key**（§5.4）→ 應該是 `0x6B13B6B43F959856`（玩家）；高位非 0。
4. 手動觸發一次 `spawnPed(自己的 model key, 前方 3 m, 0.0f)` → 確認眼前出現一個 ped、`DOES_ENTITY_EXIST` 為真。
5. 對那個 ped 每幀 `SET_ENTITY_COORDS` + `SET_ENTITY_HEADING` → 確認它會跟你貼著走、不會抖到穿透地面。
6. 以上都過 → 才接網路協定。

---

## 13. §K 「v1 建議關閉的功能」— 低信心或高崩潰風險

| 功能 | 相關 native | 關閉理由 |
|---|---|---|
| **載具同步** | `GET_VEHICLE_PED_IS_USING` L3505、`IS_PED_IN_ANY_VEHICLE` L3571、`IS_PED_IN_VEHICLE` L3581、`SET_PED_INTO_VEHICLE` L3775、`spawnVehicle` main.h L76 | 全部只有 `corroborated`，且 4 個的參數數量與 GTA V 不合；座位/上車時機/生成失敗處理全部是額外複雜度 |
| **畫面名牌 / 3D→2D 投影** | `GET_SCREEN_COORD_FROM_WORLD_COORD` L1684（`Any` 未知）、CAM 系列 L544/L546/L552（單位未知） | 可能寫壞記憶體；手動投影需要相機角度單位與 FOV 軸向，全部未驗證 |
| **地面貼合 / 穿地自動修正** | `GET_GROUND_Z_AND_NORMAL_FOR_3D_COORD` L2474、`PLACE_ENTITY_ON_GROUND_PROPERLY` L1116 | 輸出指標語意未驗證；非必要（spawn 本身會落地） |
| **設定關係群組** | `SET_PED_RELATIONSHIP_GROUP_HASH` L3801、`GET_PED_RELATIONSHIP_GROUP_*` L3485/L3487 | 需要有效 hash；先用 `SET_ENTITY_INVINCIBLE` 頂著 |
| **TASK 系列（轉身、待機、跟隨）** | `TASK_TURN_PED_TO_FACE_ENTITY` L6460、`SET_PED_DESIRED_HEADING` L3763 | 6 個參數一半未知；每幀重下會抖動、搶 AI |
| **碰撞開關** | `SET_ENTITY_COLLISION` L1146 | 關掉穿地/穿牆；三個 BOOL 未知 |
| **刪除 / 回收實體** | `DELETE_PED` L3389、`DELETE_ENTITY` L960、`SET_*_AS_NO_LONGER_NEEDED` L1136/L1196/L1198/L1200 | `Any p0` 是指標還是值未驗證；先「不刪、只無害化」（§11.3） |
| **寫入血量** | `SET_ENTITY_HEALTH` L1160（5 參數）、`SET_PED_MAX_HEALTH` L3785、`SET_ENTITY_MAX_HEALTH` L1172、`VI_SET_PED_VITAL` L3871 | 參數語意／vital index 未知；v1 讓遠端 ped 無敵就沒有「設定血量」的需求 |
| **`SET_ENTITY_COORDS_NO_OFFSET`** | L1152 | 沒有官方範例；與 `SET_ENTITY_COORDS` 的差異未驗證 |
| **直接呼叫 async 建立 native** | `VI_CREATE_PED_ASYNC` L3863、`VI_CREATE_VEHICLE_ASYNC` L7406 | 需要 task type token + pin + 正確 heap；錯誤會延遲崩潰（`SPAWNING.md` §2、L157–L159） |
| **`REQUEST_MODEL` / `HAS_MODEL_LOADED`** | L6058 / L6008 | 參數是 `Hash`(32-bit) 與 64-bit key 矛盾；而且 `SPAWNING.md` L136–L137 實測不需要 request |
| **任何 `guide` / `guide-order-conflict` / `unnamed` native** | e.g. `_GET_GROUND_Z_AND_MATERIAL_FOR_3D_COORD` L2778（guide） | 名稱完全未驗證 |
| **任何參數標 `Any` 但你不知道語意的 native** | 全標頭通用 | `README.md` L201：「Argument meanings marked `Any` are unknown」 |

---

## 14. §L 實作雷區（會實際咬人的 15 件事）

1. **單位不一致（最容易中）**：`README.md` L193 說 heading 是**弧度**；`PROTOCOL.md` §2.4/§2.5 的 `heading` 欄位是 **0..360 度**，伺服器還會把它正規化到 `[0,360)`（§5）。轉換在插件做，別把弧度直接塞進封包。
2. **32-bit Hash 截斷**：`GET_ENTITY_MODEL` 的包裝回傳 `Hash`，只拿得到低 32 位；`Hash`→`uint64_t` 還會靜默轉型。v1 一律用 §5.3 的 raw 版。
3. **`Any` = 未知**：`README.md` L201 白紙黑字。看到 `Any` 一律當「可能是指標、也可能不是」，不要自己編。
4. **`Entity` 是 16 bytes**：不要當 int/handle 存，不要用 `== 0` 判斷（用 `valid()`），也不要用 `uint64_t` 變數存（會只存一半）。
5. **`nativeCall()` 的回傳指標會被覆寫**：`vh::invoke` 內部立刻 memcpy（`nativecaller.h` L36），你手寫 raw 呼叫時也要「呼叫完馬上讀」，中間不要再呼叫別的 native。
6. **只能在 script fiber**：`WAIT`（main.h L21–L22）、native（L27–L28）、`spawnPed`（L72–L73）都一樣。**keyboard handler 不是 fiber**、`DllMain` 也不是。
7. **`spawnPed` 會卡好幾幀、約 200 ms**：不要每幀嘗試；用 §7 的狀態機＋2 秒冷卻。生成期間你的 tick 不會跑。
8. **`spawnPed` 失敗只給你 `FALSE`**：原因在 `ViceHook.log`；常見原因是 model key 錯（32-bit）或 build 不符。
9. **9 個 id 可能綁不上**：6,820/6,829（上游 ViceHook README L189–L190）→ 呼叫前用 `nativeExists` 檢查、失敗要降級而不是照樣跑。
10. **遊戲每一幀會把狀態設回去**：官方菜單都要「Toggles are re-applied while on」（`README.md` L86）→ `SET_ENTITY_INVINCIBLE`、`SET_BLOCKING_OF_NON_TEMPORARY_EVENTS` 這類狀態請**每幀重套**。
11. **座標基準點要往返測試**：`GET_ENTITY_COORDS` 讀到的 z 與 `spawnPed`/`SET_ENTITY_COORDS` 的 z 是否同一個 origin（腳底 vs 身體中心）**沒有文件保證**。第一次上機做：A 讀座標 → B 用同一組座標生成 → B 再讀回 → 比對三者。不一致就代表要補偏移。
12. **死亡重生會換 ped**：玩家死後 `PLAYER_PED_ID()` 會換一個新的；你快取的 `Ped me` 會過期。每幀重新取並用 `DOES_ENTITY_EXIST` 驗證。另外 `HELLO` 只送一次 model key（`PROTOCOL.md` §2.1）——重生後模型可能變了，但**重送 `HELLO` 救不了**：
  §3 的冪等路徑遇到同一來源位址會直接回舊 `playerId`，伺服器保留第一次的暱稱與 model key，新值被無視
  （`server/index.js` 的 `existing` 分支）。真要更新模型得先 `BYE` 再 `HELLO`，代價是拿到一個**新的**
  `playerId`，其他玩家會看到你「離開又加入」、替身重新生成。所以除非模型真的變了，重生後別主動重連。
13. **遠端 ped 的 AI 會跟你打架**：不關事件阻擋，它會自己走開、逃離槍聲、被車撞。`SET_BLOCKING_OF_NON_TEMPORARY_EVENTS(TRUE)` + `SET_ENTITY_INVINCIBLE(TRUE)` 每幀重套是基本盤。
14. **所有 tick 在同一個 game script thread**：`README.md` L241–L243 說明插件 script 都在同一個 thread 上跑（entity 旗標是「設定它的 script thread 擁有」）。這是好事（一致），但代表你**不要在別的 thread 呼叫 native**。
15. **native 呼叫有防護但會回 0**：`README.md` L247「a fault is caught, logged once per native, and returns zeros」→ 呼叫錯的 native 不一定會炸，而是「安靜地回 0」。所以**每個回傳值都要檢查**，不然你會拿著 0 座標繼續跑。

**額外（生成器錯誤的實例，請一起警惕）**：

| Native | id(hex) | C++ 簽名原文 | 信心 / 行號 | 建議用法 | 風險 |
|---|---|---|---|---|---|
| `ENTITY::GET_ENTITY_SPEED_VECTOR` | `0x95BE623A0D24F67E` | `Vector3 GET_ENTITY_SPEED_VECTOR(Vector3 p0, BOOL p1)` | corroborated L1022 | **不要用** | 第一個參數型別是 `Vector3` 而不是 `Entity`，明顯是生成器的型別錯誤 → 這證明「corroborated 的**參數型別**也可能是錯的」；本文件所有「參數語意未驗證」的警語都是因此而來 |

---

## 15. 首次上機驗證清單（console 指令，30 分鐘）

ViceHook 的 console 按 `` ` `` 打開（`README.md` L98–L117）。每行都會進 `ViceConsole.log`。

| # | console 指令 | 驗什麼 | 對照本節 |
|---|---|---|---|
| 1 | `GET_ENTITY_MODEL me` | 玩家 64-bit key（實測輸出 `0x6B13B6B43F959856`） | §5、§15 第 1 點 |
| 2 | `GET_ENTITY_COORDS me false` | 座標讀取與 `FALSE` 參數可用 | `README.md` L105 |
| 3 | `GET_ENTITY_HEADING me` | 面北 / 面西各讀一次 → 判斷**度或弧度**、0 點、正負號 | §14 第 1 點 |
| 4 | `GET_ENTITY_HEALTH me` / `GET_ENTITY_MAX_HEALTH me false` | 血量上限是不是 200 | §4 |
| 5 | `SET_ENTITY_COORDS me $1 false false false false -1.0` | 官方傳送範例；確認參數形狀 | `README.md` L106 |
| 6 | `spawn ped 0x6B13B6B43F959856` | `spawnPed` 的等價路線（console 版），確認 64-bit key 可用 | `README.md` L116–L117 |
| 7 | `GET_SCREEN_COORD_FROM_WORLD_COORD here &0 &1` | `Any p1/p2` 是否為 float 輸出指標 | §9.1（**v1 不進正式流程**） |
| 8 | `GET_GROUND_Z_AND_NORMAL_FOR_3D_COORD here &0 &1` | 地面 z buffer 的型別/順序 | §10 |
| 9 | `trace GET_ENTITY_MODEL` 然後上車/下車 | 遊戲自己怎麼用這個 native、model key 怎麼變 | `README.md` L123–L134 |
| 10 | **在插件裡**做：`spawnPed` 生成一個 ped → 呼叫 `TryDeletePed(ped)`（§11.2）並 `logLine` 結果 | 測 `Any p0` 是指標還是值（`ped` 是否被清零、`DOES_ENTITY_EXIST` 是否變 false） | §11.2 |

> console 的 `$1 $2 ...` 是前一次結果、`&0`…`&7` 是 zeroed buffer（用完會顯示內容）、`me` 是本地 ped、`here` 是本地位置（`README.md` L111–L114）。

---

## 附錄 A：引用行號總表（`natives.h`，1-based；信心註解在 `行號-1`）

| 行號 | Native | id(hex) | 信心 |
|---|---|---|---|
| L544 | `CAM::GET_GAMEPLAY_CAM_COORD` | `0xF467A691A6ACDFDF` | corroborated |
| L546 | `CAM::GET_GAMEPLAY_CAM_FOV` | `0x311391AF095691A5` | corroborated |
| L552 | `CAM::GET_GAMEPLAY_CAM_ROT` | `0xA7D6A859FDAD2D4A` | corroborated |
| L960 | `ENTITY::DELETE_ENTITY` | `0x42E65B68B32C7387` | corroborated |
| L966 | `ENTITY::DOES_ENTITY_EXIST` | `0xD1F0E9882BD42914` | corroborated |
| L990 | `ENTITY::GET_ENTITY_COORDS` | `0x6C660BB25792A0F9` | verified-medium |
| L994 | `ENTITY::GET_ENTITY_HEADING` | `0x91D0AAF83DCF226A` | corroborated |
| L996 | `ENTITY::GET_ENTITY_HEALTH` | `0x158C3F087DC97878` | verified-high |
| L1000 | `ENTITY::GET_ENTITY_HEIGHT_ABOVE_GROUND` | `0x5F709C16F2C4A451` | verified-medium |
| L1004 | `ENTITY::GET_ENTITY_MAX_HEALTH` | `0x92E8F3C3EA28A89F` | verified-high |
| L1006 | `ENTITY::GET_ENTITY_MODEL` | `0x6DEF2C9A2589560C` | corroborated |
| L1020 | `ENTITY::GET_ENTITY_SPEED` | `0x5ACC207E04945AEF` | corroborated |
| L1022 | `ENTITY::GET_ENTITY_SPEED_VECTOR` | `0x95BE623A0D24F67E` | corroborated |
| L1076 | `ENTITY::IS_ENTITY_A_MISSION_ENTITY` | `0xB24B442EEC7E6F09` | corroborated |
| L1082 | `ENTITY::IS_ENTITY_DEAD` | `0x18AFB44582A4E077` | corroborated |
| L1084 | `ENTITY::IS_ENTITY_IN_AIR` | `0xB68DFF497791C813` | corroborated |
| L1092 | `ENTITY::IS_ENTITY_ON_SCREEN` | `0x272487E09EC3EA2A` | corroborated |
| L1116 | `ENTITY::PLACE_ENTITY_ON_GROUND_PROPERLY` | `0x6188D2D66A786EC4` | corroborated |
| L1134 | `ENTITY::SET_ENTITY_AS_MISSION_ENTITY` | `0xF7D1A79123E63D77` | corroborated |
| L1136 | `ENTITY::SET_ENTITY_AS_NO_LONGER_NEEDED` | `0xE9D4698BB68E2D07` | corroborated |
| L1146 | `ENTITY::SET_ENTITY_COLLISION` | `0xF6BAC47309907DF6` | corroborated |
| L1150 | `ENTITY::SET_ENTITY_COORDS` | `0xF9F5FD94F97BC258` | verified-medium |
| L1152 | `ENTITY::SET_ENTITY_COORDS_NO_OFFSET` | `0x53E25C7ADC65CCAE` | corroborated |
| L1158 | `ENTITY::SET_ENTITY_HEADING` | `0xBA3B9AE430D463F9` | corroborated |
| L1160 | `ENTITY::SET_ENTITY_HEALTH` | `0x742054EA53D89812` | verified-medium |
| L1162 | `ENTITY::SET_ENTITY_INVINCIBLE` | `0x3BD903475A3C78C9` | verified-medium |
| L1172 | `ENTITY::SET_ENTITY_MAX_HEALTH` | `0x7A68274AE9918309` | corroborated |
| L1194 | `ENTITY::SET_ENTITY_VISIBLE` | `0x37B27ED0E86B4B03` | corroborated |
| L1196 | `ENTITY::SET_OBJECT_AS_NO_LONGER_NEEDED` | `0xA45A5C19C51DD214` | corroborated |
| L1198 | `ENTITY::SET_PED_AS_NO_LONGER_NEEDED` | `0xC9AB631CDA6A22BD` | corroborated |
| L1200 | `ENTITY::SET_VEHICLE_AS_NO_LONGER_NEEDED` | `0xBE729DC69D64058B` | corroborated |
| L1206 | `ENTITY::VI_GET_ENTITY_BONE_POSITION_PACKED` | `0x27306B56B7FA2D4E` | verified-descriptive |
| L1684 | `GRAPHICS::GET_SCREEN_COORD_FROM_WORLD_COORD` | `0x3374F13934AF2850` | corroborated |
| L1942 | `GRAPHICS::_GET_ASPECT_RATIO` | `0xF9F0FE6C20641BA6` | verified-medium |
| L2470 | `MISC::GET_FRAME_TIME` | `0xEB31C3C7A18DFDD6` | verified-high |
| L2472 | `MISC::GET_GAME_TIMER` | `0x582C0998B0981713` | verified-high |
| L2474 | `MISC::GET_GROUND_Z_AND_NORMAL_FOR_3D_COORD` | `0x9CE61954D5D63565` | corroborated |
| L2778 | `MISC::_GET_GROUND_Z_AND_MATERIAL_FOR_3D_COORD` | `0x004F7197441A49C1` | guide |
| L3389 | `PED::DELETE_PED` | `0x066C9A3A33F10EBF` | corroborated |
| L3485 | `PED::GET_PED_RELATIONSHIP_GROUP_DEFAULT_HASH` | `0xE84E1C71BD022F0F` | corroborated |
| L3487 | `PED::GET_PED_RELATIONSHIP_GROUP_HASH` | `0x9D26A0FB82422FB7` | corroborated |
| L3505 | `PED::GET_VEHICLE_PED_IS_USING` | `0xE5D157829F6B52FE` | corroborated |
| L3531 | `PED::IS_PED_DEAD_OR_DYING` | `0x7736AFC7CCE82124` | corroborated |
| L3571 | `PED::IS_PED_IN_ANY_VEHICLE` | `0xE2DA35F466854298` | corroborated |
| L3581 | `PED::IS_PED_IN_VEHICLE` | `0xD86446245C11B5F8` | corroborated |
| L3595 | `PED::IS_PED_ON_FOOT` | `0x4C80A64DFE011982` | corroborated |
| L3681 | `PED::SET_BLOCKING_OF_NON_TEMPORARY_EVENTS` | `0x9268240B607556B2` | corroborated |
| L3737 | `PED::SET_PED_CAN_RAGDOLL` | `0xA95AB1D54ED7C88F` | corroborated |
| L3763 | `PED::SET_PED_DESIRED_HEADING` | `0xD557018F55A58131` | corroborated |
| L3775 | `PED::SET_PED_INTO_VEHICLE` | `0x61E3F9C208A4F29D` | corroborated |
| L3785 | `PED::SET_PED_MAX_HEALTH` | `0xB0CBE62C0A09C873` | corroborated |
| L3801 | `PED::SET_PED_RELATIONSHIP_GROUP_HASH` | `0x7D62226D37F58B53` | corroborated |
| L3863 | `PED::VI_CREATE_PED_ASYNC` | `0x84FAC91ED5FE7B56` | inferred-medium |
| L3865 | `PED::VI_GET_PED_VITAL` | `0x8A0D044446E8FB87` | verified-descriptive |
| L3867 | `PED::VI_GET_PED_VITAL_MAX` | `0x9B2B5774602469A3` | verified-descriptive |
| L3871 | `PED::VI_SET_PED_VITAL` | `0xC3357AF4A6E5DEC9` | verified-descriptive |
| L4595 | `PED::_GET_NUM_FREE_SLOTS_IN_PED_POOL` | `0x356EA71DCEC88712` | verified-high |
| L4860 | `PLAYER::GET_PLAYERS_LAST_VEHICLE` | `0xF4F4E615D069188D` | verified-medium |
| L4862 | `PLAYER::GET_PLAYER_INDEX` | `0x26A8372BB81C7A4F` | corroborated |
| L4866 | `PLAYER::GET_PLAYER_PED` | `0x2DFE46C8D8A0DAA1` | corroborated |
| L4902 | `PLAYER::PLAYER_PED_ID` | `0x6471F11FF69D8A77` | verified-medium |
| L4958 | `PLAYER::VI_GET_PLAYER_CHARACTER_HASH` | `0x6BB683FC651CCE47` | verified-descriptive |
| L4962 | `PLAYER::VI_GET_SECONDARY_PLAYER_PED` | `0xDA47D31E9BE29968` | verified-descriptive |
| L6008 | `STREAMING::HAS_MODEL_LOADED` | `0x622A2E49ED7C4747` | corroborated |
| L6058 | `STREAMING::REQUEST_MODEL` | `0x9DB903CF05D701C5` | corroborated |
| L6068 | `STREAMING::SET_MODEL_AS_NO_LONGER_NEEDED` | `0xD742B065B5269106` | corroborated |
| L6460 | `TASK::TASK_TURN_PED_TO_FACE_ENTITY` | `0xEEACAC53A52DC2BF` | corroborated |
| L7036 | `VEHICLE::DELETE_VEHICLE` | `0x73B58F071DF56F62` | corroborated |
| L7406 | `VEHICLE::VI_CREATE_VEHICLE_ASYNC` | `0xE964952958DEF7B3` | inferred-medium |

> 共 **69** 個 native，全部由上面的內文表格自動彙整並逐列檢查（名稱、id、信心註解、namespace 四項都比對過 `natives.h`）。
> 信心註解固定在本表行號的**上一行**。

## 附錄 B：**不存在**的函式（不要用相似名稱頂替）

以下名稱在本專案需求裡被提到，但 **`natives.h` 13831 行裡沒有**（已用精確 grep 確認，包含 `static inline` 全檔）：

| 需求名稱 | 狀態 | 實際可用的替代 |
|---|---|---|
| `PLAYER_ID` | **不存在** | `PLAYER::GET_PLAYER_INDEX()`（corroborated，L4862） |
| `GET_PLAYER_PED_SCRIPT_INDEX` | **不存在** | `PLAYER::GET_PLAYER_INDEX()` + `PLAYER::GET_PLAYER_PED(int)`（L4866） |
| `CREATE_PED` | **不存在** | 用 SDK `spawnPed`（`main.h` L77）；低階是 `PED::VI_CREATE_PED_ASYNC`（L3863，**不要直接呼叫**） |
| `CREATE_VEHICLE` | **不存在** | SDK `spawnVehicle`（`main.h` L76）；低階 `VEHICLE::VI_CREATE_VEHICLE_ASYNC`（L7406） |
| `CREATE_OBJECT` | **不存在** | SDK `spawnObject`（`main.h` L75）；低階 `OBJECT::VI_CREATE_OBJECT_ASYNC`（L3038） |
| `GET_GROUND_Z_FOR_3D_COORD` | **不存在** | `MISC::GET_GROUND_Z_AND_NORMAL_FOR_3D_COORD`（L2474，輸出指標）或 `ENTITY::GET_ENTITY_HEIGHT_ABOVE_GROUND`（L1000，verified-medium） |
| `IS_ENTITY_ALIVE` | **不存在** | `ENTITY::IS_ENTITY_DEAD`（L1082）取反，或 `GET_ENTITY_HEALTH > 0` |
| `IS_PED_INJURED` | **不存在** | `PED::IS_PED_DEAD_OR_DYING`（L3531） |
| `GET_PED_HEALTH` / `SET_PED_HEALTH` | **不存在** | `ENTITY::GET_ENTITY_HEALTH`（L996）/ `ENTITY::SET_ENTITY_HEALTH`（L1160，v1 不用） |
| `GET_PED_ARMOUR` / `SET_PED_ARMOUR` | **不存在** | 無替代（v1 不需要護甲） |
| `DELETE_PED(Ped*)` 的 GTA V 式簽名 | 名稱存在但**簽名不同**（`Any p0`） | 見 §11.1 的推論 |

> 這些「不存在」不是 SDK 漏了，而是 GTA VI 的腳本 VM 換了模型：沒有同步式 `CREATE_*`（`SPAWNING.md` §1「There is no CREATE_PED」，L14），實體一律 async 建立。

## 附錄 C：信心等級數值分布（可重現）

| 註解字串 | 數量 |
|---|---|
| `// unnamed` | 4,776 |
| `// corroborated` | 1,165 |
| `// guide` | 550 |
| `// inferred-medium` | 194 |
| `// guide-order-conflict` | 53 |
| `// inferred-high` | 29 |
| `// verified-descriptive` | 22 |
| `// verified-high` | 20 |
| `// verified-medium` | 18 |
| `// verified-deny` | 2 |
| **合計** | **6,829** |

重現方式（在 `SDK/inc/natives.h` 上）：

```powershell
$f = "…\SDK\inc\natives.h"
$lines = Get-Content $f
($lines | Select-String '^\s*//\s*(verified-[a-z]+|corroborated|inferred-[a-z]+|guide|guide-order-conflict|unnamed)\s*$').Count
# 每一行信心註解的下一行都是 static inline …，兩者成對出現
```

---

*本文件只描述 `natives.h` 這個 build（1.0.2.1 / PE 1794606036）的實際內容。若要對照其他 build，請重新跑附錄 A 的行號檢查，而不是相信本文件的數字。*
