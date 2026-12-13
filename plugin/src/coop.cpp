// GTA6Coop — GTA VI 非官方聯機插件（ViceHook .asi 外掛）
//
// 架構：
//   遊戲行程 (larp.exe)
//     └─ ViceHook.dll          ← mods\ 載入器 + script hook
//         └─ GTA6Coop.asi      ← 本檔（註冊一條 script fiber）
//              ├─ 每幀讀本地玩家座標 → UDP → 中繼伺服器
//              └─ 收到其他玩家座標 → 生成/驅動遠端 ped（spawnPed + SET_ENTITY_COORDS）
//
// 這不是「遊戲內建聯機」：沒有伺服器權威模擬、沒有任務同步、沒有官方 GTA Online 連線。
// 它只是把「每個人的位置」互相廣播，並用一群 NPC ped 當作其他玩家的替身。
//
// 執行緒模型：全部在 ViceHook 給的 script fiber 上跑（native 只能從 script fiber 呼叫），
//            不開額外執行緒，UDP 為非阻塞。
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <tlhelp32.h>

#include <cmath>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "vh_api.h"
#include "natives_ext.h"
#include "config.h"
#include "net.h"
#include "serverlist.h"
#include "menu.h"

// ===========================================================================
// vh 命名空間的全域定義（標頭只宣告 extern）
// ===========================================================================
namespace vh {
Api     g_api;
HMODULE g_hookModule = nullptr;
}  // namespace vh

// ===========================================================================
// 常數
// ===========================================================================
#define GTA6COOP_VERSION "1.2.0"
static const char* kPluginTag = "[GTA6Coop] ";
static const uint32_t kExpectedGameTimestamp = 1794606036u;  // Xbox Series v1.0.2.1
static const uint32_t kExpectedHookMin = 0x00000300u;        // ViceHook >= 0.3.0 (0xMMmmpp)

// v1.0.2.1 實測：GET_ENTITY_HEADING 回傳的是「弧度」（見 docs/NATIVE_MAP.md §15）
//   實測 heading=5.21681 搭配 forward=(0.88, 0.48) → -sin(5.21681)=0.8765, cos=0.4814 ✓
static const float kRad2Deg = 57.29577951308232f;
static const float kDeg2Rad = 0.017453292519943295f;

// 通訊
static const uint64_t kHelloSlowMs     = 4000;
static const uint64_t kHelloFastMs     = 400;
static const uint64_t kHelloGiveUpMs   = 12000;
static const uint64_t kPingIntervalMs  = 2000;
static const uint64_t kSnapshotStaleMs = 4000;
static const uint64_t kRejectRetryMs   = 8000;
static const uint64_t kSpawnRetryMs    = 3000;

// 顯示
// HUD 配色：跟選單同一套（近黑 + 灰階 + 琥珀）。遊戲內沒有反鋸齒，飽和度越低越耐看。
static const uint32_t kColPanel   = 0x0A0D12D8u;
static const uint32_t kColPanelHi = 0x0F131AD8u;
static const uint32_t kColText    = 0xE8EDF2FFu;
static const uint32_t kColDim     = 0x9AA7B4FFu;
static const uint32_t kColGood    = 0x7FD8A0FFu;
static const uint32_t kColWarn    = 0xE8C06AFFu;
static const uint32_t kColBad     = 0xE4736AFFu;
static const uint32_t kColAccent  = 0xE0B45CFFu;
static const uint32_t kColHair    = 0xFFFFFF12u;

// ===========================================================================
// 全域狀態
// ===========================================================================
static HMODULE  g_self = nullptr;
static HMODULE  g_hookModule = nullptr;

static std::string g_baseDir;      // 設定/日誌所在目錄（ViceHook 的 mods 目錄）
static std::string g_iniPath;
static std::string g_logPath;
static FILE*       g_logFile = nullptr;
static bool        g_logOk = false;

static Config   g_cfg;
static bool     g_initialized = false;
static UdpNet   g_net;

enum LinkState { LINK_IDLE, LINK_HELLOING, LINK_CONNECTED, LINK_STALE, LINK_REJECTED, LINK_NONET };
static LinkState g_link = LINK_IDLE;
static std::string g_lastReject;

static uint32_t g_nonce = 0;
static uint32_t g_playerId = 0;
static uint32_t g_sessionId = 0;
static uint32_t g_serverTick = 0;
static uint64_t g_serverTimeMs = 0;
static int      g_pingMs = -1;
static int      g_snapshotHz = 20;

static uint64_t g_lastHello = 0;
static uint64_t g_helloStart = 0;
static uint64_t g_lastState = 0;
static uint64_t g_lastPing = 0;
static uint64_t g_lastSnapshot = 0;
static uint64_t g_lastRejectAt = 0;
static uint64_t g_lastFrame = 0;
static uint32_t g_seq = 1;

static uint64_t g_localModelKey = 0;
static Vector3  g_localPos{};
static float    g_localHeading = 0;
static float    g_localSpeed = 0;
static uint8_t  g_localFlags = 0;
static uint8_t  g_localHealth = 0;
static uint64_t g_localVehModelKey = 0;
static uint32_t g_localWeaponHash = 0;
static int      g_hudVisible = 1;
static bool     g_nametags = false;
static bool     g_verbose = false;
static int      g_spawnBudgetThisFrame = 0;

// 可選 native 是否存在（nativeExists 探測結果）
struct Features {
    bool screenProjection = false;
    bool groundZ = false;
    bool pedTask = false;
    bool vehicle = false;
    bool checked = false;
};
static Features g_feat;

// 伺服器列表與遊戲內選單
static sl::ServerList g_servers;
static ui::Menu       g_menu;
static DWORD          g_menuKey = VK_F7;   // 使用者指定：F7 開選單（F9 是 LARP 幀率面板）
static DWORD          g_hudKey  = VK_F5;   // 原本的 HUD 開關搬到 F5
static std::string    g_serversPath;

// ===========================================================================
// 日誌
// ===========================================================================
static void logOpen();
static void logClose();

static void LogRaw(const char* fmt, ...) {
    char msg[1024];
    va_list ap;
    va_start(ap, fmt);
    vsnprintf(msg, sizeof(msg), fmt, ap);
    va_end(ap);
    msg[sizeof(msg) - 1] = 0;

    if (g_logFile) {
        SYSTEMTIME st;
        GetLocalTime(&st);
        fprintf(g_logFile, "[%02d:%02d:%02d.%03d] %s\n", st.wHour, st.wMinute,
                st.wSecond, st.wMilliseconds, msg);
        fflush(g_logFile);
    }
    if (vh::g_api.logLine) {
        std::string line = std::string(kPluginTag) + msg;
        vh::g_api.logLine(line.c_str());
    }
}

#define LOGF(...) LogRaw(__VA_ARGS__)
#define LOGV(...) do { if (g_verbose) LogRaw(__VA_ARGS__); } while (0)

static void logOpen() {
    if (!g_cfg.log || g_logOk) return;
    // 超過 1MB 就截斷重寫，避免長期累積
    FILE* probe = fopen(g_logPath.c_str(), "rb");
    if (probe) {
        fseek(probe, 0, SEEK_END);
        long sz = ftell(probe);
        fclose(probe);
        if (sz > 1024 * 1024) DeleteFileA(g_logPath.c_str());
    }
    g_logFile = fopen(g_logPath.c_str(), "ab");
    if (g_logFile) {
        g_logOk = true;
    }
}

static void logClose() {
    if (g_logFile) { fclose(g_logFile); g_logFile = nullptr; }
    g_logOk = false;
}

// ===========================================================================
// 小工具
// ===========================================================================
static double NowMs() { return (double)GetTickCount64(); }

static float Dist(const Vector3& a, const Vector3& b) {
    float dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
    return sqrtf(dx * dx + dy * dy + dz * dz);
}

static float NormHeading(float h) {
    while (h < 0) h += 360.0f;
    while (h >= 360.0f) h -= 360.0f;
    return h;
}

static float LerpAngle(float from, float to, float t) {
    float d = NormHeading(to - from);
    if (d > 180.0f) d -= 360.0f;
    return NormHeading(from + d * t);
}

// 清洗暱稱/聊天：去除控制字元與可能被當成標記的字元
static std::string Sanitize(const std::string& in, size_t maxBytes) {
    std::string out;
    out.reserve(in.size() < maxBytes ? in.size() : maxBytes);
    for (unsigned char c : in) {
        if (c < 0x20 || c == 0x7F) continue;
        if (c == '<' || c == '>' || c == '&' || c == '"' || c == '\'') continue;
        if (out.size() >= maxBytes) break;
        out.push_back((char)c);
    }
    // 若剛好切在 UTF-8 字元中間，把不完整的尾段去掉（不要切出半個中文字）
    size_t i = out.size();
    size_t cont = 0;
    while (i > 0 && cont < 3 && ((unsigned char)out[i - 1] & 0xC0) == 0x80) { i--; cont++; }
    if (i > 0) {
        unsigned char lead = (unsigned char)out[i - 1];
        size_t need = 0;
        if ((lead & 0xE0) == 0xC0) need = 1;
        else if ((lead & 0xF0) == 0xE0) need = 2;
        else if ((lead & 0xF8) == 0xF0) need = 3;
        if (cont < need) out.resize(i - 1);
    }
    return out;
}

// ===========================================================================
// 遠端玩家
// ===========================================================================
struct Peer {
    uint32_t id = 0;
    std::string name;
    uint64_t modelKey = 0;
    uint64_t vehModelKey = 0;
    Vector3  target{};
    Vector3  display{};
    float    targetH = 0;
    float    displayH = 0;
    float    speed = 0;
    uint8_t  flags = 0;
    uint8_t  health = 0;
    uint32_t lastSeq = 0;
    bool     dead = false;

    Entity   ped{};
    bool     hasPed = false;
    double   lastSpawnTry = 0;
    double   lastSeen = 0;
    int      spawnFails = 0;
    bool     loggedSpawnFail = false;
    int      diagCount = 0;      // 定位檢查次數（生成後前幾秒）
    double   diagNext = 0;
    // v1.1：載具 / 武器 / 動作
    Entity   veh{};
    bool     hasVeh = false;
    double   lastVehTry = 0;
    bool     loggedVehFail = false;
    uint32_t weaponHash = 0;
    uint32_t appliedWeapon = 0;
    double   lastTaskAt = 0;
};

static std::vector<Peer> g_peers;

static Peer* FindPeer(uint32_t id) {
    for (auto& p : g_peers) if (p.id == id) return &p;
    return nullptr;
}

static void DespawnPeer(Peer& p) {
    // 先處理載具
    if (p.hasVeh) {
        if (nv::DOES_ENTITY_EXIST(p.veh)) {
            nv::SET_ENTITY_VISIBLE(p.veh, false);
            nv::SET_ENTITY_COLLISION(p.veh, false, false, false);
            nv::FREEZE_ENTITY_POSITION(p.veh, true);
        }
        p.veh = Entity::none();
        p.hasVeh = false;
    }
    if (!p.hasPed) return;
    if (nv::DOES_ENTITY_EXIST(p.ped)) {
        if (g_cfg.deleteRemote) {
            // 標頭把 DELETE_PED 宣告成 1 個 Any（＝16-byte 參照的位址），
            // 這裡照 GTA V 的 DELETE_PED(Ped*) 慣例傳位址。
            nv::SET_ENTITY_AS_MISSION_ENTITY(p.ped, true, false);
            Entity tmp = p.ped;
            nv::DELETE_PED_PTR(tmp);
            LOGV("已刪除替身 #%u", p.id);
        } else {
            // v1 預設：不刪除，只「無害化」。理由見 SPAWNING.md：
            // 用錯參數形狀的刪除可能弄壞腳本堆積，之後才崩潰，比留著更危險。
            nv::SET_ENTITY_VISIBLE(p.ped, false);
            nv::SET_ENTITY_COLLISION(p.ped, false, false, false);
            nv::SET_ENTITY_INVINCIBLE(p.ped, true);
            nv::SET_BLOCKING_OF_NON_TEMPORARY_EVENTS(p.ped, true);
            nv::FREEZE_ENTITY_POSITION(p.ped, true);
            LOGV("已無害化替身 #%u（delete_remote=0）", p.id);
        }
    }
    p.ped = Entity::none();
    p.hasPed = false;
}

static void ClearPeers() {
    for (auto& p : g_peers) DespawnPeer(p);
    g_peers.clear();
}

// ===========================================================================
// 傳送
// ===========================================================================
static void SendHello() {
    proto::Writer w(proto::HELLO);
    w.u32(g_nonce);
    w.u32(g_cfg.password.empty() ? 0u : proto::fnv1a32(g_cfg.password));
    std::string nm = Sanitize(g_cfg.name, 24);
    w.str8(nm);
    w.u64(g_cfg.modelKey != 0 ? g_cfg.modelKey : g_localModelKey);
    w.u8(1);
    w.finish();
    if (g_net.sendPacket(w.data(), w.size())) {
        LOGV("HELLO sent (%u bytes, name=%s, model=0x%llX)", (unsigned)w.size(),
             nm.c_str(), (unsigned long long)g_localModelKey);
    }
    g_lastHello = (uint64_t)NowMs();
}

static void SendState() {
    proto::Writer w(proto::STATE);
    w.u32(g_seq++);
    w.f32(g_localPos.x);
    w.f32(g_localPos.y);
    w.f32(g_localPos.z);
    w.f32(NormHeading(g_localHeading));
    w.f32(g_localSpeed);
    w.u8(g_localFlags);
    w.u8(g_localHealth);
    w.u64(g_localVehModelKey);   // v2：載具 model key（步行 0）
    w.u32(g_localWeaponHash);    // v2：手上武器 hash（徒手 0）
    w.finish();
    g_net.sendPacket(w.data(), w.size());
    g_lastState = (uint64_t)NowMs();
}

static void SendPing() {
    proto::Writer w(proto::PING);
    w.u32(g_nonce ^ 0x9E3779B9u);
    w.u64((uint64_t)NowMs());
    w.finish();
    g_net.sendPacket(w.data(), w.size());
    g_lastPing = (uint64_t)NowMs();
}

static void SendBye() {
    if (!g_net.ready() || g_playerId == 0) return;
    proto::Writer w(proto::BYE);
    w.u32(g_playerId);
    w.finish();
    g_net.sendPacket(w.data(), w.size());
}

// ===========================================================================
// 接收
// ===========================================================================
static void HandleWelcome(proto::Reader& r) {
    uint32_t pid = r.u32();
    uint32_t sid = r.u32();
    uint64_t stime = r.u64();
    uint8_t maxPlayers = r.u8();
    uint8_t count = r.u8();
    uint16_t hz = r.u16();
    if (!r.ok()) return;

    g_playerId = pid;
    g_sessionId = sid;
    g_serverTimeMs = stime;
    g_snapshotHz = hz ? hz : 20;
    g_link = LINK_CONNECTED;
    g_lastSnapshot = (uint64_t)NowMs();
    g_pingMs = -1;
    ClearPeers();

    LOGF("WELCOME playerId=%u session=0x%08X players=%u/%u hz=%u", pid, sid, count,
         maxPlayers, hz);
    if (vh::g_api.showNotification && g_cfg.notifications) {
        char b[160];
        snprintf(b, sizeof(b), "GTA6Coop: 已連上伺服器（你是 #%u，線上 %u 人）", pid, count);
        vh::g_api.showNotification(b);
    }
}

static void HandleReject(proto::Reader& r) {
    uint8_t reason = r.u8();
    std::string msg = r.str8(120);
    if (!r.ok()) return;
    g_link = LINK_REJECTED;
    g_lastReject = msg;
    g_lastRejectAt = (uint64_t)NowMs();
    g_playerId = 0;
    ClearPeers();
    LOGF("REJECT reason=%u msg=%s", reason, msg.c_str());
    if (vh::g_api.showNotification && g_cfg.notifications) {
        char b[200];
        snprintf(b, sizeof(b), "GTA6Coop: 無法加入（%s）", msg.c_str());
        vh::g_api.showNotification(b);
    }
}

static void HandlePong(proto::Reader& r) {
    uint32_t token = r.u32();
    uint64_t clientTime = r.u64();
    uint64_t serverTime = r.u64();
    if (!r.ok()) return;
    (void)token;
    (void)serverTime;
    double now = NowMs();
    if (clientTime > 0 && now >= (double)clientTime) {
        int rtt = (int)(now - (double)clientTime);
        if (rtt >= 0 && rtt < 60000) g_pingMs = rtt;
    }
}

static void HandleSnapshot(proto::Reader& r) {
    uint32_t tick = r.u32();
    uint8_t count = r.u8();
    if (!r.ok()) return;
    if (count > 32) { LOGF("SNAPSHOT count=%u 不合理，丟棄", count); return; }

    double now = NowMs();
    g_serverTick = tick;
    g_lastSnapshot = (uint64_t)now;
    if (g_link == LINK_STALE) {
        g_link = LINK_CONNECTED;
        LOGF("連線恢復（STALE -> CONNECTED）");
    }

    // 先把所有 peer 標記為「本輪未出現」，出現的再清掉標記
    for (auto& p : g_peers) p.lastSeen = 0;

    for (uint8_t i = 0; i < count; i++) {
        uint32_t pid = r.u32();
        uint32_t lastSeq = r.u32();
        float x = r.f32(), y = r.f32(), z = r.f32();
        float heading = r.f32(), speed = r.f32();
        uint8_t flags = r.u8();
        uint8_t health = r.u8();
        std::string name = r.str8(32);
        uint64_t modelKey = r.u64();
        uint64_t vehModelKey = r.u64();
        uint32_t weaponHash = r.u32();
        if (!r.ok()) { LOGF("SNAPSHOT 解析失敗（第 %u 筆），整包丟棄", i); return; }
        if (pid == 0 || pid == g_playerId) continue;

        Peer* p = FindPeer(pid);
        if (!p) {
            Peer np;
            np.id = pid;
            np.name = Sanitize(name, 24);
            np.modelKey = modelKey;
            np.target = Vector3{x, y, z, 0};
            np.display = np.target;
            np.targetH = NormHeading(heading);
            np.displayH = np.targetH;
            np.lastSeen = now;
            g_peers.push_back(np);
            p = &g_peers.back();
            LOGF("玩家加入 #%u \"%s\" model=0x%llX 位置 (%.1f, %.1f, %.1f)",
                 pid, p->name.c_str(), (unsigned long long)modelKey, x, y, z);
            if (vh::g_api.showNotification && g_cfg.notifications) {
                char b[160];
                snprintf(b, sizeof(b), "GTA6Coop: %s 加入了（#%u）",
                         p->name.empty() ? "玩家" : p->name.c_str(), pid);
                vh::g_api.showNotification(b);
            }
        } else {
            p->lastSeen = now;
        }
        if (!name.empty()) p->name = Sanitize(name, 24);
        if (modelKey != 0) p->modelKey = modelKey;
        p->vehModelKey = vehModelKey;
        p->weaponHash = weaponHash;
        p->target = Vector3{x, y, z, 0};
        p->targetH = NormHeading(heading);
        p->speed = speed;
        p->flags = flags;
        p->health = health;
        p->lastSeq = lastSeq;
        p->dead = (flags & proto::F_DEAD) != 0;
    }

    // 移除本輪未出現的
    for (size_t i = 0; i < g_peers.size();) {
        if (g_peers[i].lastSeen == 0) {
            LOGF("玩家離開 #%u \"%s\"", g_peers[i].id, g_peers[i].name.c_str());
            if (vh::g_api.showNotification && g_cfg.notifications) {
                char b[160];
                snprintf(b, sizeof(b), "GTA6Coop: %s 離開了",
                         g_peers[i].name.empty() ? "玩家" : g_peers[i].name.c_str());
                vh::g_api.showNotification(b);
            }
            DespawnPeer(g_peers[i]);
            g_peers.erase(g_peers.begin() + (long)i);
        } else {
            ++i;
        }
    }
    (void)g_serverTimeMs;
}

static void PumpReceive() {
    uint8_t buf[proto::kMaxPacket];
    // 每幀最多處理 128 個封包，避免斷線時卡住
    for (int iter = 0; iter < 128; iter++) {
        int n = g_net.recvPacket(buf, sizeof(buf));
        if (n <= 0) break;
        proto::Reader r(buf, (size_t)n);
        if (!r.headerOk()) { LOGV("丟棄壞封包（magic/version 不符，%d bytes）", n); continue; }
        switch (r.type()) {
            case proto::WELCOME:  HandleWelcome(r);  break;
            case proto::REJECT:   HandleReject(r);   break;
            case proto::SNAPSHOT: HandleSnapshot(r); break;
            case proto::PONG:     HandlePong(r);     break;
            default: break;
        }
    }
}

// ===========================================================================
// 本地玩家狀態
// ===========================================================================
static bool ReadLocalPlayer() {
    Entity me = nv::PLAYER_PED_ID();
    if (!me.valid() || !nv::DOES_ENTITY_EXIST(me)) return false;
    g_localPos = nv::GET_ENTITY_COORDS(me, true);
    // heading 單位：v1.0.2.1 實測為弧度，協議統一用「度」
    float hRaw = nv::GET_ENTITY_HEADING(me);
    g_localHeading = NormHeading(g_cfg.headingUnits == 1 ? hRaw * kRad2Deg : hRaw);
    g_localSpeed = nv::GET_ENTITY_SPEED(me);
    if (g_localModelKey == 0) {
        uint64_t mk = nv::GET_ENTITY_MODEL_KEY(me);
        if (mk != 0) {
            g_localModelKey = mk;
            LOGF("偵測到本地玩家 model key = 0x%llX", (unsigned long long)mk);
        }
    }

    // 旗標 / 血量
    uint8_t flags = 0;
    bool dead = nv::IS_ENTITY_DEAD(me) || nv::IS_PED_DEAD_OR_DYING(me, false);
    if (dead) flags |= proto::F_DEAD;
    if (nv::IS_ENTITY_IN_AIR(me)) flags |= proto::F_IN_AIR;
    if (nv::IS_PED_IN_ANY_VEHICLE(me, false, false, false)) flags |= proto::F_IN_VEHICLE;
    else flags |= proto::F_ON_FOOT;
    g_localFlags = flags;

    // v2：載具 model key（在車上才有）與手上武器 hash
    g_localVehModelKey = 0;
    g_localWeaponHash = 0;
    if (flags & proto::F_IN_VEHICLE) {
        Entity veh = nv::GET_VEHICLE_PED_IS_USING(me, true);
        if (veh.valid() && nv::DOES_ENTITY_EXIST(veh)) {
            g_localVehModelKey = nv::GET_ENTITY_MODEL_KEY(veh);
        }
    }
    {
        uint32_t wh = 0;
        if (nv::GET_CURRENT_PED_WEAPON(me, &wh, 0, false)) g_localWeaponHash = wh;
    }

    int hp = nv::GET_ENTITY_HEALTH(me);
    if (hp < 0) hp = 0;
    if (hp > 255) hp = 255;
    g_localHealth = (uint8_t)hp;
    return true;
}

// ===========================================================================
// 遠端 ped 維護
// ===========================================================================
static void ConfigureRemotePed(Entity ped) {
    nv::SET_ENTITY_INVINCIBLE(ped, true);
    nv::SET_BLOCKING_OF_NON_TEMPORARY_EVENTS(ped, true);
    nv::SET_ENTITY_COLLISION(ped, g_cfg.remoteCollision, g_cfg.remoteCollision,
                             g_cfg.remoteCollision);
    if (g_cfg.freezeRemote) nv::FREEZE_ENTITY_POSITION(ped, true);
    if (g_feat.pedTask) {
        // 讓 ped 面向自己的行進方向（低風險的 task，不是導航）
        nv::SET_PED_KEEP_TASK(ped, true);
    }
}

static void UpdatePeerPeds(float dt) {
    g_spawnBudgetThisFrame = 1;  // spawnPed 會等好幾幀，每幀最多生成一個

    for (auto& p : g_peers) {
        // ---- 生成 ----
        if (!p.hasPed) {
            if (g_link != LINK_CONNECTED && g_link != LINK_STALE) continue;
            // 太遠的先不生成（省資源，也避免在未載入的區域生成）
            if (Dist(g_localPos, p.target) > 800.0f) {
                p.display = p.target;
                continue;
            }
            double now = NowMs();
            if (now - p.lastSpawnTry < (double)kSpawnRetryMs) continue;
            if (g_spawnBudgetThisFrame <= 0) continue;

            uint64_t model = p.modelKey != 0 ? p.modelKey : g_localModelKey;
            if (model == 0) { continue; }  // 本機都還沒拿到 model，下一幀再說
            if (!vh::g_api.spawnPed) {
                p.loggedSpawnFail = true;
                continue;
            }

            p.lastSpawnTry = now;
            g_spawnBudgetThisFrame--;
            Ped out{};
            VBOOL ok = vh::g_api.spawnPed(model, p.target, p.targetH, &out);
            if (ok && out.valid()) {
                p.ped = out;
                p.hasPed = true;
                p.display = p.target;
                p.displayH = p.targetH;
                p.spawnFails = 0;
                ConfigureRemotePed(p.ped);
                p.diagCount = 0;
                p.diagNext = NowMs() + 1000.0;
                LOGF("已生成遠端替身 #%u \"%s\" model=0x%llX 於 (%.1f, %.1f, %.1f)", p.id,
                     p.name.c_str(), (unsigned long long)model, p.target.x, p.target.y,
                     p.target.z);
            } else {
                p.spawnFails++;
                if (!p.loggedSpawnFail || p.spawnFails % 5 == 0) {
                    LOGF("spawnPed 失敗 #%u \"%s\" model=0x%llX（第 %d 次，遊戲可能拒絕此模型）",
                         p.id, p.name.c_str(), (unsigned long long)model, p.spawnFails);
                    p.loggedSpawnFail = true;
                }
            }
            continue;
        }

        // ---- 存活檢查 ----
        if (!nv::DOES_ENTITY_EXIST(p.ped)) {
            LOGV("#%u 的 ped 已消失，重新生成", p.id);
            p.ped = Entity::none();
            p.hasPed = false;
            p.lastSpawnTry = 0;
            continue;
        }
        if (nv::IS_ENTITY_DEAD(p.ped) || nv::IS_PED_DEAD_OR_DYING(p.ped, false)) {
            LOGV("#%u 的 ped 死亡，重生", p.id);
            DespawnPeer(p);
            p.lastSpawnTry = 0;
            continue;
        }

        // ---- 插值 ----
        float tau = (float)g_cfg.interpMs / 1000.0f;
        float k = (tau <= 0.0001f) ? 1.0f : (1.0f - expf(-dt / tau));
        if (k < 0) k = 0;
        if (k > 1) k = 1;

        float dist = Dist(p.display, p.target);
        if (dist > 60.0f || p.speed > 25.0f || tau <= 0.0001f) {
            p.display = p.target;                 // 直接吸附
        } else {
            p.display.x += (p.target.x - p.display.x) * k;
            p.display.y += (p.target.y - p.display.y) * k;
            p.display.z += (p.target.z - p.display.z) * k;
        }
        p.displayH = LerpAngle(p.displayH, p.targetH, k);

        float hOut = (g_cfg.headingUnits == 1) ? p.displayH * kDeg2Rad : p.displayH;
        bool inVehicle = ((p.flags & proto::F_IN_VEHICLE) != 0) && p.vehModelKey != 0;

        // ---- 載具同步（v1.1）----
        if (g_cfg.syncVehicle && inVehicle) {
            if (!p.hasVeh && vh::g_api.spawnVehicle) {
                double nowV = NowMs();
                if (nowV - p.lastVehTry > 3000.0) {
                    p.lastVehTry = nowV;
                    Vehicle out{};
                    VBOOL ok = vh::g_api.spawnVehicle(p.vehModelKey, p.display, p.displayH, &out);
                    if (ok && out.valid()) {
                        p.veh = out;
                        p.hasVeh = true;
                        nv::SET_ENTITY_INVINCIBLE(p.veh, true);
                        nv::SET_PED_INTO_VEHICLE(p.ped, p.veh, -1);
                        LOGF("已生成載具給替身 #%u model=0x%llX", p.id,
                             (unsigned long long)p.vehModelKey);
                    } else if (!p.loggedVehFail) {
                        p.loggedVehFail = true;
                        LOGF("載具生成失敗 #%u model=0x%llX（退回只顯示行人）", p.id,
                             (unsigned long long)p.vehModelKey);
                    }
                }
            }
            if (p.hasVeh && nv::DOES_ENTITY_EXIST(p.veh)) {
                nv::SET_ENTITY_COORDS(p.veh, p.display, false, false, false, false, -1.0f);
                nv::SET_ENTITY_HEADING(p.veh, p.displayH);
                if (!nv::IS_PED_IN_VEHICLE(p.ped, p.veh, false, false, false)) {
                    nv::SET_PED_INTO_VEHICLE(p.ped, p.veh, -1);
                }
                if (g_cfg.syncWeapon && p.weaponHash != p.appliedWeapon) {
                    nv::SET_CURRENT_PED_WEAPON(p.ped, p.weaponHash);
                    p.appliedWeapon = p.weaponHash;
                }
                continue;  // 在車上就不再處理行人移動
            }
        } else if (p.hasVeh) {
            // 下車：把替身的載具收起來（無害化，避免腳本堆積風險）
            if (nv::DOES_ENTITY_EXIST(p.veh)) {
                nv::SET_ENTITY_VISIBLE(p.veh, false);
                nv::SET_ENTITY_COLLISION(p.veh, false, false, false);
                nv::FREEZE_ENTITY_POSITION(p.veh, true);
            }
            p.veh = Entity::none();
            p.hasVeh = false;
            p.appliedWeapon = 0;
            LOGV("替身 #%u 下車", p.id);
        }

        // ---- 走路/跑步動畫（v1.1）：用任務導航，只有太遠或靜止才硬設座標 ----
        bool moving = p.speed > 0.4f;
        if (g_cfg.syncAnim && moving && dist > 1.5f && dist < 20.0f) {
            double nowT = NowMs();
            if (nowT - p.lastTaskAt > 500.0) {
                p.lastTaskAt = nowT;
                float spd = p.speed;
                if (spd < 1.0f) spd = 1.0f;
                if (spd > 8.0f) spd = 8.0f;
                nv::TASK_GO_TO_COORD_ANY_MEANS(p.ped, p.target, spd, Entity::none(), false, 0,
                                               0.0f);
            }
            nv::SET_ENTITY_HEADING(p.ped, hOut);  // 只微調朝向，不硬拉座標以免打斷動畫
        } else {
            if (dist > 20.0f) {
                nv::CLEAR_PED_TASKS(p.ped, false, false);  // 傳送前先清掉舊任務
            }
            if (g_cfg.positionNative == 1) {
                nv::SET_ENTITY_COORDS_NO_OFFSET(p.ped, p.display, false, false, false, 0.0f);
            } else {
                // 官方 console 範例的參數形狀：SET_ENTITY_COORDS me $1 false false false false -1.0
                nv::SET_ENTITY_COORDS(p.ped, p.display, false, false, false, false, -1.0f);
            }
            nv::SET_ENTITY_HEADING(p.ped, hOut);
            if (g_feat.pedTask) nv::SET_PED_DESIRED_HEADING(p.ped, hOut);
        }

        // ---- 武器顯示（步行時；純視覺）----
        if (g_cfg.syncWeapon && p.weaponHash != p.appliedWeapon) {
            nv::SET_CURRENT_PED_WEAPON(p.ped, p.weaponHash);
            p.appliedWeapon = p.weaponHash;
        }

        // ---- 定位檢查（生成後前 3 秒，每秒一次）：確認「設定的座標」真的生效 ----
        if (p.diagCount < 3) {
            double dn = NowMs();
            if (dn >= p.diagNext) {
                p.diagCount++;
                p.diagNext = dn + 1000.0;
                if (nv::DOES_ENTITY_EXIST(p.ped)) {
                    Vector3 actual = nv::GET_ENTITY_COORDS(p.ped, false);
                    float hActual = nv::GET_ENTITY_HEADING(p.ped);
                    float err = Dist(actual, p.target);
                    LOGF("替身 #%u 定位檢查：目標(%.2f, %.2f, %.2f) 實際(%.2f, %.2f, %.2f) 誤差 %.2f m；heading 實際 %.4f(%s) -> %s",
                         p.id, p.target.x, p.target.y, p.target.z, actual.x, actual.y,
                         actual.z, err, hActual,
                         g_cfg.headingUnits == 1 ? "弧度" : "度",
                         err < 2.0f ? "位置 OK" : "位置偏差過大");
                }
            }
        }
    }
}

// ===========================================================================
// 狀態機
// ===========================================================================
static void UpdateLink() {
    double now = NowMs();

    switch (g_link) {
        case LINK_IDLE:
            break;

        case LINK_NONET:
            // 沒有 socket：每秒嘗試重連
            if (now - (double)g_lastHello > 1000) {
                std::string err;
                if (g_net.start(g_cfg.host, g_cfg.port, err)) {
                    g_link = LINK_HELLOING;
                    g_helloStart = (uint64_t)now;
                    g_nonce = (uint32_t)((now * 2654435761.0) + (double)GetCurrentProcessId());
                    if (g_nonce == 0) g_nonce = 0x12345678;
                    SendHello();
                    LOGF("已建立 socket 到 %s:%d", g_cfg.host.c_str(), g_cfg.port);
                } else {
                    g_lastHello = (uint64_t)now;
                    LOGF("連線失敗：%s", err.c_str());
                }
            }
            break;

        case LINK_HELLOING: {
            uint64_t since = (uint64_t)now - g_helloStart;
            uint64_t interval = since > kHelloGiveUpMs ? kHelloSlowMs : kHelloFastMs;
            if ((uint64_t)now - g_lastHello >= interval) {
                if (since > kHelloGiveUpMs) {
                    LOGV("HELLO 已重送 %llu 秒仍無回應", (unsigned long long)(since / 1000));
                }
                SendHello();
            }
            break;
        }

        case LINK_REJECTED:
            if (now - (double)g_lastRejectAt >= (double)kRejectRetryMs) {
                LOGF("重試連線（先前被拒：%s）", g_lastReject.c_str());
                g_link = LINK_HELLOING;
                g_helloStart = (uint64_t)now;
                SendHello();
            }
            break;

        case LINK_CONNECTED:
        case LINK_STALE: {
            // 8 秒完全沒快照：伺服器可能已把我們移除（遊戲暫停/換網路/伺服器重啟），
            // 重新握手才不會永遠卡在 STALE。
            if (now - (double)g_lastSnapshot > 8000.0) {
                LOGF("8 秒沒有快照，重新握手（可能被伺服器移除）");
                ClearPeers();
                g_playerId = 0;
                g_link = LINK_HELLOING;
                g_helloStart = (uint64_t)now;
                g_lastHello = 0;
                SendHello();
                break;
            }
            if (now - (double)g_lastSnapshot > (double)kSnapshotStaleMs) {
                if (g_link == LINK_CONNECTED) {
                    g_link = LINK_STALE;
                    LOGF("超過 %llu ms 沒收到快照，標記為 STALE", (unsigned long long)kSnapshotStaleMs);
                }
            }
            uint64_t stateInterval = (uint64_t)(1000 / (g_cfg.hz > 0 ? g_cfg.hz : 20));
            if ((uint64_t)now - g_lastState >= stateInterval) SendState();
            if ((uint64_t)now - g_lastPing >= kPingIntervalMs) SendPing();
            break;
        }
    }
}

// ===========================================================================
// UI
// ===========================================================================
// 目前伺服器在清單裡的自報名稱（沒有就回 nullptr）
static const char* CurrentServerName() {
    int i = g_servers.IndexOf(g_cfg.host, g_cfg.port);
    if (i >= 0 && !g_servers.entries[(size_t)i].serverName.empty()) {
        return g_servers.entries[(size_t)i].serverName.c_str();
    }
    return nullptr;
}

static const char* LinkText() {
    switch (g_link) {
        case LINK_HELLOING:  return "連線中…";
        case LINK_CONNECTED: return "已連線";
        case LINK_STALE:     return "連線不穩";
        case LINK_REJECTED:  return "被拒絕";
        case LINK_NONET:     return "未連線";
        default:             return "待機";
    }
}

static uint32_t LinkColor() {
    switch (g_link) {
        case LINK_CONNECTED: return kColGood;
        case LINK_STALE:     return kColWarn;
        case LINK_REJECTED:  return kColBad;
        default:             return kColDim;
    }
}

static void DrawHud() {
    if (!g_cfg.hud || !g_hudVisible) return;
    if (!vh::g_api.drawRect || !vh::g_api.drawText) return;

    const float s = (float)g_cfg.hudScale / 100.0f;
    const float x = 0.014f, y = 0.020f;
    const float lh = 0.0205f * s;
    const float fs = 0.0158f * s;
    const float fsMeta = 0.0132f * s;
    const float panelW = 0.262f * s;
    const float padX = 0.008f;

    int shown = 0;
    for (auto& p : g_peers) {
        (void)p;
        if (++shown >= 8) break;
    }
    const int lines = 2 + shown;
    const float panelH = lh * (float)lines + 0.018f * s;
    const float px = x - 0.008f * s, py = y - 0.010f * s;

    vh::g_api.drawRect(px, py, panelW, panelH, kColPanel);
    vh::g_api.drawRect(px, py, 0.0015f, panelH, kColAccent);

    const float right = x + panelW - padX;
    char buf[256];
    float yy = y;

    // 第一行：連線狀態（左）＋ 延遲（右）。版本號不放在 HUD，那是給人看的，不是給玩家看的。
    const char* state = LinkText();
    vh::g_api.drawText(state, x, yy, fs, LinkColor(), 0);
    if (g_pingMs >= 0 && (g_link == LINK_CONNECTED || g_link == LINK_STALE)) {
        snprintf(buf, sizeof(buf), "%d ms", g_pingMs);
        vh::g_api.drawText(buf, right, yy, fsMeta, kColDim, 2);
    }
    yy += lh;

    // 第二行：伺服器名（左）＋ 人數（右）
    if (g_link == LINK_CONNECTED || g_link == LINK_STALE) {
        const char* sname = CurrentServerName();
        const char* label = sname ? sname : g_cfg.host.c_str();
        std::string line2 = label;
        if (line2.size() > 16) line2 = line2.substr(0, 15) + "…";
        vh::g_api.drawText(line2.c_str(), x, yy, fsMeta, kColDim, 0);
        snprintf(buf, sizeof(buf), "%d 人", (int)g_peers.size() + 1);
        vh::g_api.drawText(buf, right, yy, fsMeta, kColDim, 2);
    } else if (g_link == LINK_REJECTED) {
        std::string r = g_lastReject;
        if (r.size() > 20) r = r.substr(0, 19) + "…";
        vh::g_api.drawText(r.c_str(), x, yy, fsMeta, kColBad, 0);
    } else {
        std::string hp = sl::HostPortText(g_cfg.host, g_cfg.port);
        snprintf(buf, sizeof(buf), "%s", hp.c_str());
        vh::g_api.drawText(buf, x, yy, fsMeta, kColDim, 0);
    }
    yy += lh;

    // 表頭細線
    vh::g_api.drawRect(x, yy - 0.004f, panelW - padX * 2.0f, 0.0008f, kColHair);

    // 玩家列：名字（左）｜旗標（固定欄）｜距離（右對齊）
    const float colFlag = x + 0.132f * s;
    float ry = yy + 0.002f;
    for (auto& p : g_peers) {
        if (ry > py + panelH - lh * 0.6f) break;
        float d = Dist(g_localPos, p.target);
        std::string nm = p.name.empty() ? "玩家" : p.name;
        if (nm.size() > 12) nm = nm.substr(0, 11) + "…";
        vh::g_api.drawText(nm.c_str(), x, ry, fs * 0.94f, p.hasPed ? kColText : kColWarn, 0);

        if (p.dead) {
            vh::g_api.drawText("亡", colFlag, ry, fsMeta, kColBad, 0);
        } else if ((p.flags & proto::F_IN_VEHICLE) != 0) {
            vh::g_api.drawText("車", colFlag, ry, fsMeta, kColDim, 0);
        }

        snprintf(buf, sizeof(buf), "%4.0f m", d);
        vh::g_api.drawText(buf, right, ry, fsMeta, kColDim, 2);

        vh::g_api.drawRect(x, ry + lh - 0.006f, panelW - padX * 2.0f, 0.0008f, kColHair);
        ry += lh;
    }
}
static void DrawNametags() {
    if (!g_cfg.nametags || !g_nametags || !g_feat.screenProjection) return;
    if (!vh::g_api.drawText) return;

    for (auto& p : g_peers) {
        if (!p.hasPed) continue;
        Vector3 top = p.display;
        top.z += 1.15f;
        float sx = 0, sy = 0;
        if (!nv::GET_SCREEN_COORD_FROM_WORLD_COORD(top, &sx, &sy)) continue;
        if (sx < 0.02f || sx > 0.98f || sy < 0.02f || sy > 0.98f) continue;
        vh::g_api.drawText(p.name.empty() ? "玩家" : p.name.c_str(), sx, sy, 0.016f,
                           kColText, 1);
    }
}

// ===========================================================================
// 鍵位名稱 -> VK、切換伺服器
// ===========================================================================
static DWORD KeyFromName(const std::string& nameIn, DWORD fallback) {
    std::string name = nameIn;
    for (auto& c : name) c = (char)toupper((unsigned char)c);
    if (name.size() >= 2 && name[0] == 'F') {
        int n = atoi(name.c_str() + 1);
        if (n >= 1 && n <= 12) return VK_F1 + (DWORD)(n - 1);
    }
    if (name == "TAB") return VK_TAB;
    if (name == "INSERT") return VK_INSERT;
    if (name.size() == 1) {
        char c = name[0];
        if ((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')) return (DWORD)c;
    }
    return fallback;
}

static const char* KeyName(DWORD vk) {
    // 環狀緩衝：同一次 printf 內連續呼叫多個 KeyName 時不會互相覆蓋
    static char bufs[4][8];
    static int  idx = 0;
    char* b = bufs[idx = (idx + 1) & 3];
    if (vk >= VK_F1 && vk <= VK_F12) {
        snprintf(b, 8, "F%d", (int)(vk - VK_F1 + 1));
    } else if (vk >= 0x30 && vk <= 0x5A) {
        b[0] = (char)(vk & 0xFF);
        b[1] = 0;
    } else {
        snprintf(b, 8, "0x%02X", (unsigned)(vk & 0xFF));
    }
    return b;
}

// 切換到指定伺服器（保留連線狀態機，重設 socket）
static void ConnectTo(const std::string& host, int port, const std::string& password) {
    LOGF("切換伺服器 -> %s:%d", host.c_str(), port);
    SendBye();
    ClearPeers();
    g_playerId = 0;
    g_net.stop();
    g_cfg.host = host;
    g_cfg.port = port;
    g_cfg.password = password;
    g_nonce = (uint32_t)(NowMs() * 2654435761.0) ^ (uint32_t)GetCurrentProcessId();
    if (g_nonce == 0) g_nonce = 0x0BADF00D;
    // 記住這次連的伺服器（下次啟動自動連它）
    {
        std::string p = g_baseDir + "\\GTA6Coop.lastserver";
        FILE* lf = fopen(p.c_str(), "wb");
        if (lf) {
            fprintf(lf, "%s\n%d\n", host.c_str(), port);
            fclose(lf);
        }
    }
    std::string err;
    if (g_net.start(host, port, err)) {
        g_link = LINK_HELLOING;
        g_helloStart = (uint64_t)NowMs();
        g_lastHello = 0;
        g_lastSnapshot = (uint64_t)NowMs();
        SendHello();
        if (vh::g_api.showNotification && g_cfg.notifications) {
            char b[160];
            std::string hp2 = sl::HostPortText(host, port);
        snprintf(b, sizeof(b), "GTA6Coop: 連線到 %s", hp2.c_str());
            vh::g_api.showNotification(b);
        }
    } else {
        g_link = LINK_NONET;
        g_lastHello = 0;
        LOGF("連線失敗：%s", err.c_str());
        if (vh::g_api.showNotification && g_cfg.notifications) {
            vh::g_api.showNotification("GTA6Coop: 連線失敗（詳見 GTA6Coop.log）");
        }
    }
}

// ===========================================================================
// 鍵盤
// ===========================================================================
static void OnKey(DWORD key, WORD repeats, BYTE scanCode, VBOOL isExtended,
                  VBOOL isWithAlt, VBOOL wasDownBefore, VBOOL isUpNow) {
    (void)repeats; (void)scanCode; (void)isExtended; (void)isWithAlt;
    if (wasDownBefore || isUpNow) return;  // 只在按下瞬間觸發

    try {
        // ---- 選單開著：所有按鍵都交給選單，避免誤觸遊戲 ----
        if (g_menu.open) {
            if (key == g_menuKey) { g_menu.Close(); return; }   // 同一鍵關閉
            LOGV("選單按鍵: 0x%02X (%s)", (unsigned)key, KeyName(key));
            bool wasInput = (g_menu.inputMode != ui::Menu::InputMode::None);
            bool wasHelp = g_menu.help;
            int count = (int)g_servers.entries.size();
            g_menu.HandleKey(key, (size_t)count, 11);
            if (!wasInput && !wasHelp) {
                if (key == 'R') {
                    g_servers.StartProbeAll();
                    LOGF("重新探測 %d 台伺服器", count);
                } else if ((key == VK_RETURN || key == VK_SPACE || key == 'F') && count > 0 &&
                           g_menu.inputMode == ui::Menu::InputMode::None && !g_menu.help) {
                    g_menu.RequestConnect(g_servers.entries[(size_t)g_menu.sel]);
                }
            }
            return;
        }

        // ---- 選單關著 ----
        if (key == g_menuKey) {
            g_menu.Toggle();
            if (g_menu.open) {
                g_servers.StartProbeAll();
                LOGF("開啟伺服器列表（%d 台）", (int)g_servers.entries.size());
            }
            return;
        }
        if (key == g_hudKey) {
            g_hudVisible = !g_hudVisible;
            return;
        }
        if (key == VK_F6) {
            LOGF("手動重連（F6）");
            ConnectTo(g_cfg.host, g_cfg.port, g_cfg.password);
            return;
        }
        if (key == VK_F3) {
            g_nametags = !g_nametags;
            if (vh::g_api.showNotification && g_cfg.notifications) {
                vh::g_api.showNotification(g_nametags ? "GTA6Coop: 名牌 開" : "GTA6Coop: 名牌 關");
            }
            return;
        }
    } catch (...) {
        LogRaw("OnKey 攔截到例外（已忽略）");
    }
}
// ===========================================================================
// 初始化
// ===========================================================================
static std::string ModuleDir(HMODULE mod) {
    char path[MAX_PATH] = {0};
    if (!GetModuleFileNameA(mod, path, MAX_PATH)) return std::string();
    std::string p(path);
    size_t slash = p.find_last_of("\\/");
    return slash == std::string::npos ? std::string() : p.substr(0, slash);
}

static void ProbeFeatures() {
    if (g_feat.checked) return;
    g_feat.checked = true;
    auto has = [](uint64_t id) {
        return vh::g_api.nativeExists ? (vh::g_api.nativeExists(id) != 0) : true;
    };
    g_feat.screenProjection = has(0x3374F13934AF2850ull);
    g_feat.groundZ          = has(0x9CE61954D5D63565ull);
    g_feat.pedTask          = has(0xEEACAC53A52DC2BFull);  // TASK_TURN_PED_TO_FACE_ENTITY
    g_feat.vehicle          = has(0xE5D157829F6B52FEull);
    LOGF("native 探測：screenProjection=%d groundZ=%d pedTask=%d vehicle=%d",
         (int)g_feat.screenProjection, (int)g_feat.groundZ, (int)g_feat.pedTask,
         (int)g_feat.vehicle);
}

static void Initialize() {
    g_initialized = true;

    // 目錄：優先 ViceHook 所在目錄（即 mods 目錄），其次本模組目錄
    std::string dirs[2];
    dirs[0] = ModuleDir(g_hookModule);
    dirs[1] = ModuleDir(g_self);
    g_baseDir = dirs[0].empty() ? dirs[1] : dirs[0];
    if (g_baseDir.empty()) g_baseDir = ".";

    g_iniPath = g_baseDir + "\\GTA6Coop.ini";
    int keys = cfg::load(g_iniPath, g_cfg);
    if (keys == 0) {
        LOGF("找不到設定檔 %s，使用預設值（127.0.0.1:24888）", g_iniPath.c_str());
    }

    g_logPath = g_baseDir + "\\GTA6Coop.log";
    logOpen();

    LOGF("================ GTA6Coop %s 啟動 ================", GTA6COOP_VERSION);
    LOGF("模組目錄：%s", g_baseDir.c_str());
    LOGF("設定檔：%s（讀到 %d 個 key）", g_iniPath.c_str(), keys);
    LOGF("伺服器：%s:%d  暱稱：%s  hz=%d  interp=%dms  設定 model=0x%llX",
         g_cfg.host.c_str(), g_cfg.port, g_cfg.name.c_str(), g_cfg.hz, g_cfg.interpMs,
         (unsigned long long)g_cfg.modelKey);
    LOGF("heading 單位：%s（v1.0.2.1 實測為弧度）  座標寫入：%s  刪除替身：%s",
         g_cfg.headingUnits == 1 ? "弧度" : "度",
         g_cfg.positionNative == 1 ? "SET_ENTITY_COORDS_NO_OFFSET" : "SET_ENTITY_COORDS",
         g_cfg.deleteRemote ? "是" : "否（只無害化）");

    g_verbose = g_cfg.verbose;
    g_nametags = true;
    g_hudVisible = g_cfg.hud ? 1 : 0;

    if (vh::g_api.getGameVersion) {
        uint32_t ver = vh::g_api.getGameVersion();
        if (ver != kExpectedGameTimestamp) {
            LOGF("警告：遊戲版號 0x%08X 與預期的 0x%08X 不同，native 可能位移錯誤",
                 ver, kExpectedGameTimestamp);
        } else {
            LOGF("遊戲版號符合 v1.0.2.1（0x%08X）", ver);
        }
    }
    if (vh::g_api.getHookVersion) {
        uint32_t hv = vh::g_api.getHookVersion();
        LOGF("ViceHook 版本 0x%08X", hv);
        if (hv < kExpectedHookMin) LOGF("警告：ViceHook 版本過舊，spawnPed 可能不存在");
    }

    ProbeFeatures();

    // 快捷鍵（可由 ini 改）
    g_menuKey = KeyFromName(g_cfg.menuKey, VK_F7);
    g_hudKey  = KeyFromName(g_cfg.hudKey, VK_F5);
    LOGF("快捷鍵：選單=%s  HUD=%s  重連=F6  名牌=F3", KeyName(g_menuKey), KeyName(g_hudKey));

    // 伺服器清單
    g_serversPath = g_baseDir + "\\GTA6Coop.servers";
    if (!g_cfg.serversFile.empty()) {
        const std::string& sf = g_cfg.serversFile;
        if (sf.size() > 1 && sf[1] == ':') {
            g_serversPath = sf;                       // 絕對路徑
        } else {
            g_serversPath = g_baseDir + "\\" + sf;     // 相對 mods 目錄
        }
    }
    // 上次連過的伺服器優先（讓「換過服」的設定活過重開遊戲）
    {
        std::string p = g_baseDir + "\\GTA6Coop.lastserver";
        FILE* lf = fopen(p.c_str(), "rb");
        if (lf) {
            char hbuf[128] = {0};
            int lport = 0;
            if (fgets(hbuf, sizeof(hbuf), lf) && fscanf(lf, "%d", &lport) == 1) {
                std::string h = hbuf;
                while (!h.empty() && (h.back() == '\n' || h.back() == '\r' || h.back() == ' ')) h.pop_back();
                if (!h.empty() && lport > 0 && lport < 65536) {
                    LOGF("上次連線的伺服器：%s:%d（優先使用）", h.c_str(), lport);
                    g_cfg.host = h;
                    g_cfg.port = lport;
                }
            }
            fclose(lf);
        }
    }

    int nServers = g_servers.Load(g_serversPath);
    if (nServers == 0) {
        g_servers.Add(g_cfg.host, g_cfg.port, g_cfg.password, "目前伺服器");
        LOGF("找不到清單檔 %s，先用 ini 的伺服器當唯一選項（可用 F7 選單手動輸入）",
             g_serversPath.c_str());
    } else {
        LOGF("伺服器清單：%s（%d 台）", g_serversPath.c_str(), nServers);
    }
    {
        int idx = g_servers.IndexOf(g_cfg.host, g_cfg.port);
        if (idx >= 0) {
            g_menu.sel = idx;
            // 取得伺服器自報名稱（HUD 與選單都要用）
            g_servers.StartProbe(idx);
        }
    }

    if (vh::g_api.keyboardHandlerRegister) {
        vh::g_api.keyboardHandlerRegister(&OnKey);
        LOGF("鍵盤已註冊（%s 伺服器列表 / %s 面板 / F6 重連 / F3 名牌）",
             KeyName(g_menuKey), KeyName(g_hudKey));
    }

    // 開 socket 前先讀一次本地玩家：HELLO 要帶正確的 64-bit model key，
    // 否則對端只能退回「用自己的模型」，遠端替身會長錯人。
    ReadLocalPlayer();

    // 開 socket
    std::string err;
    g_nonce = (uint32_t)(NowMs() * 2654435761.0) ^ (uint32_t)GetCurrentProcessId();
    if (g_nonce == 0) g_nonce = 0x12345678;
    if (g_net.start(g_cfg.host, g_cfg.port, err)) {
        g_link = LINK_HELLOING;
        g_helloStart = (uint64_t)NowMs();
        SendHello();
        LOGF("UDP socket 就緒，開始握手");
    } else {
        g_link = LINK_NONET;
        g_lastHello = 0;
        LOGF("UDP 初始化失敗：%s（之後每秒重試）", err.c_str());
    }

    if (vh::g_api.showNotification && g_cfg.notifications) {
        char b[160];
        snprintf(b, sizeof(b), "GTA6Coop %s 已載入（F7 開關面板）", GTA6COOP_VERSION);
        vh::g_api.showNotification(b);
    }
    g_lastFrame = (uint64_t)NowMs();
}

// ===========================================================================
// 主腳本（由 ViceHook 以 fiber 形式每幀呼叫）
// ===========================================================================
static void scriptMain() {
    // 等遊戲把玩家生出來（標題畫面/載入時 PLAYER_PED_ID 無效）
    int waitTicks = 0;
    while (waitTicks < 600) {
        Entity me = nv::PLAYER_PED_ID();
        if (me.valid() && nv::DOES_ENTITY_EXIST(me) && !nv::IS_ENTITY_DEAD(me)) break;
        WAIT(100);
        waitTicks++;
    }

    try {
        Initialize();
    } catch (...) {
        LogRaw("Initialize 攔截到例外（已忽略），外掛可能無法運作");
        return;
    }

    for (;;) {
        double now = NowMs();
        float dt = (float)((now - (double)g_lastFrame) / 1000.0);
        g_lastFrame = (uint64_t)now;
        if (dt < 0.001f) dt = 0.001f;
        if (dt > 0.250f) dt = 0.250f;

        // 單幀內的任何例外都不可以冒到遊戲行程裡（會直接殺掉行程）
        try {
            if (g_net.ready()) PumpReceive();

            // 探測（選單關著也跑：HUD 要顯示伺服器名稱）
            if (g_servers.AnyProbing()) g_servers.Pump();

            // 選單：繪製 + 封鎖手把導航
            if (g_menu.open) {
                char srvBuf[96];
                snprintf(srvBuf, sizeof(srvBuf), "%s:%d", g_cfg.host.c_str(), g_cfg.port);
                ui::ConnInfo ci;
                ci.connected = (g_link == LINK_CONNECTED || g_link == LINK_STALE);
                ci.stateText = LinkText();
                ci.serverText = srvBuf;
                ci.connectedHost = g_cfg.host.c_str();
                ci.connectedPort = g_cfg.port;
                ci.pingMs = g_pingMs;
                ci.peers = (int)g_peers.size();
                g_menu.Draw(g_servers, ci);
                // 只擋手把的 d-pad / A / B；**不能擋鍵盤**，否則 ViceHook 連插件自己的按鍵事件都收不到，選單就動不了。
                if (vh::g_api.blockGameInput) vh::g_api.blockGameInput(2);
            }

            // 選單發起的連線
            {
                std::string wantHost, wantPw;
                int wantPort = 0;
                if (g_menu.TakeConnect(wantHost, wantPort, wantPw)) {
                    g_menu.Close();
                    // 手動輸入（清單裡沒有的）就記進清單檔，下次還在
                    if (g_servers.IndexOf(wantHost, wantPort) < 0) {
                        g_servers.Add(wantHost, wantPort, wantPw, "");
                        if (!g_servers.entries.empty()) {
                            g_servers.AppendToFile(g_serversPath, g_servers.entries.back());
                            LOGF("已把新伺服器寫進清單：%s:%d", wantHost.c_str(), wantPort);
                        }
                    }
                    ConnectTo(wantHost, wantPort, wantPw);
                }
            }

            if (ReadLocalPlayer()) {
                UpdateLink();
                UpdatePeerPeds(dt);
                if (!g_menu.open) {
                    DrawHud();
                    DrawNametags();
                }
            } else {
                // 玩家不在（載入/死亡重載），維持連線但不送狀態
                UpdateLink();
                if (!g_menu.open) DrawHud();
            }
        } catch (...) {
            LogRaw("單幀迴圈攔截到例外（已忽略）");
        }

        WAIT(0);
    }
}

// ===========================================================================
// 載入失敗時的說明檔
// ===========================================================================
static void WriteLoadFailLog(HMODULE hook, const char** miss, int n) {
    std::string dir = ModuleDir(g_self);
    if (dir.empty()) dir = ".";
    std::string path = dir + "\\GTA6Coop.loadfail.log";
    FILE* f = fopen(path.c_str(), "wb");
    if (f) {
        fprintf(f, "GTA6Coop %s 載入失敗\r\n\r\n", GTA6COOP_VERSION);
        fprintf(f, "ViceHook.dll 模組：%s\r\n", hook ? "已找到" : "找不到（GetModuleHandleA 失敗）");
        fprintf(f, "缺少的導出函式（%d 個）：\r\n", n);
        for (int i = 0; i < n; i++) fprintf(f, "  - %s\r\n", miss[i]);
        fprintf(f, "\r\n請確認：\r\n");
        fprintf(f, "  1. ViceHook.dll 與 GTA6Coop.asi 放在同一個 mods 目錄。\r\n");
        fprintf(f, "  2. ViceHook 版本 >= 0.3.0（本外掛需要 spawnPed / drawText / logLine）。\r\n");
        fprintf(f, "  3. 遊戲版本為 Xbox Series v1.0.2.1（PE timestamp 1794606036）。\r\n");
        fclose(f);
    }
}

// ===========================================================================
// 找 ViceHook 模組（名稱可能因載入方式而異，用 Toolhelp 枚舉比較保險）
// ===========================================================================
static HMODULE FindViceHook() {
    const char* names[] = {"ViceHook.dll", "ViceHook", "ViceHook64.dll", "vicehook.dll"};
    for (const char* n : names) {
        HMODULE h = GetModuleHandleA(n);
        if (h) return h;
    }
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPMODULE, GetCurrentProcessId());
    if (snap == INVALID_HANDLE_VALUE) return nullptr;
    HMODULE found = nullptr;
    MODULEENTRY32 me{};
    me.dwSize = sizeof(me);
    if (Module32First(snap, &me)) {
        do {
            if (strstr(me.szModule, "ViceHook") || strstr(me.szModule, "vicehook")) {
                found = me.hModule;
                break;
            }
        } while (Module32Next(snap, &me));
    }
    CloseHandle(snap);
    return found;
}

// ===========================================================================
// DllMain 階段的即時證據（此時 scriptMain 還沒跑、設定也還沒讀）
// ===========================================================================
static void BootstrapLog(const char* text) {
    std::string dir = ModuleDir(g_hookModule);
    if (dir.empty()) dir = ModuleDir(g_self);
    if (dir.empty()) dir = ".";
    std::string p = dir + "\\GTA6Coop.log";
    FILE* f = fopen(p.c_str(), "ab");
    if (!f) return;
    SYSTEMTIME st;
    GetLocalTime(&st);
    fprintf(f, "[%02d:%02d:%02d.%03d] [boot] %s\r\n", st.wHour, st.wMinute, st.wSecond,
            st.wMilliseconds, text);
    fclose(f);
}

// ===========================================================================
// DllMain
// ===========================================================================
BOOL APIENTRY DllMain(HMODULE module, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) {
        g_self = module;
        DisableThreadLibraryCalls(module);
        try {
            g_hookModule = FindViceHook();
            const char* miss[16] = {0};
            int n = vh::load(g_hookModule, miss, 16);
            if (!vh::g_api.coreOk) {
                if (!g_hookModule) {
                    // 這不是錯誤：LARP 會先把 mods 目錄裡的 .asi 當一般 DLL 載入一次，
                    // 那時 ViceHook 還沒就緒；ViceHook 之後會從自己的副本再載入一次。
                    BootstrapLog("早期載入（ViceHook 尚未就緒），本次不註冊；ViceHook 稍後會重新載入本外掛");
                } else {
                    WriteLoadFailLog(g_hookModule, miss, n);
                    BootstrapLog("載入失敗：ViceHook 導出函式解析不完整（詳見 GTA6Coop.loadfail.log）");
                }
                return TRUE;  // 不註冊 script，安靜地不影響遊戲
            }
            BootstrapLog("GTA6Coop.asi 已載入，ViceHook 導出解析成功，正在註冊 script");
            vh::g_api.scriptRegister(module, &scriptMain);
        } catch (...) {
            BootstrapLog("DllMain 攔截到例外，外掛未註冊");
            return TRUE;
        }
    } else if (reason == DLL_PROCESS_DETACH) {
        try {
            if (vh::g_api.scriptUnregister) vh::g_api.scriptUnregister(module);
            g_net.stop();
            logClose();
        } catch (...) {
        }
    }
    return TRUE;
}
