// GTA6Coop — INI 設定讀取
#pragma once
#include <windows.h>
#include <string>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cctype>

struct Config {
    // [server]
    std::string host = "127.0.0.1";
    int         port = 24888;
    std::string password;
    // [player]
    std::string name = "Player";
    uint64_t    modelKey = 0;      // 0 = 自動用本地玩家模型
    // [sync]
    int   hz = 20;                 // 每秒送幾次位置（5..50）
    int   interpMs = 120;          // 插值時間常數（0..500）
    bool  renderVehicle = false;   // v1 預設關：遠端玩家在車上時不畫載具
    bool  remoteCollision = false; // 遠端 ped 是否參與碰撞
    bool  freezeRemote = true;     // 凍結遠端 ped 物理（避免滑動/掉落）
    int   positionNative = 0;      // 0 = SET_ENTITY_COORDS（官方範例參數形狀，預設）
                                   // 1 = SET_ENTITY_COORDS_NO_OFFSET
    int   headingUnits = 1;        // 1 = 弧度（v1.0.2.1 實測）, 0 = 度
    bool  deleteRemote = false;
    // v1.1 同步開關（可在 ini 關掉）
    bool  syncAnim = true;      // 走路/跑步動畫（用任務導航）
    bool  syncVehicle = true;   // 遠端玩家開車時生成載具
    bool  syncWeapon = true;    // 遠端玩家手上的武器（純視覺）    // 玩家離開時是否真的刪除替身（v1 預設只「無害化」，避免腳本堆疊風險）
    // [ui]
    bool  hud = true;
    bool  nametags = false;        // v1 預設關（畫面投影未在實機驗證）
    bool  notifications = true;
    int   hudScale = 100;          // 50..200 (%)
    std::string menuKey = "F7";    // 開伺服器列表的鍵（F9 留給 LARP 幀率面板）
    std::string hudKey  = "F5";    // 開關狀態面板的鍵
    // [servers]
    std::string serversFile;       // 空 = 與 ini 同目錄的 GTA6Coop.servers
    std::string serverListUrl;     // 保留：遠端清單（v2）
    // [debug]
    bool  verbose = false;
    bool  log = true;
};

namespace cfg {

inline std::string trim(std::string s) {
    size_t b = 0, e = s.size();
    while (b < e && (unsigned char)s[b] <= ' ') b++;
    while (e > b && (unsigned char)s[e - 1] <= ' ') e--;
    return s.substr(b, e - b);
}

inline std::string lower(std::string s) {
    for (auto& c : s) c = (char)std::tolower((unsigned char)c);
    return s;
}

inline bool parseBool(const std::string& v, bool def) {
    std::string s = lower(trim(v));
    if (s.empty()) return def;
    if (s == "1" || s == "true" || s == "yes" || s == "on" || s == "y") return true;
    if (s == "0" || s == "false" || s == "no" || s == "off" || s == "n") return false;
    return def;
}

inline int parseInt(const std::string& v, int def) {
    try { return std::stoi(trim(v)); } catch (...) { return def; }
}

inline uint64_t parseU64(const std::string& v, uint64_t def) {
    std::string s = trim(v);
    if (s.empty()) return def;
    try {
        int base = 10;
        size_t i = 0;
        if (s.size() > 2 && s[0] == '0' && (s[1] == 'x' || s[1] == 'X')) { base = 16; i = 2; }
        return (uint64_t)std::strtoull(s.c_str() + i, nullptr, base);
    } catch (...) { return def; }
}

// 讀取設定；回傳實際讀到的 key 數量（0 = 檔案不存在）
inline int load(const std::string& path, Config& c) {
    FILE* f = fopen(path.c_str(), "rb");
    if (!f) return 0;
    std::string text;
    char buf[4096];
    size_t n;
    while ((n = fread(buf, 1, sizeof(buf), f)) > 0) text.append(buf, n);
    fclose(f);

    int count = 0;
    size_t pos = 0;
    // 去 UTF-8 BOM
    if (text.size() >= 3 && (unsigned char)text[0] == 0xEF &&
        (unsigned char)text[1] == 0xBB && (unsigned char)text[2] == 0xBF) {
        pos = 3;
    }
    while (pos <= text.size()) {
        size_t nl = text.find('\n', pos);
        std::string line = text.substr(pos, (nl == std::string::npos ? text.size() : nl) - pos);
        pos = (nl == std::string::npos) ? text.size() + 1 : nl + 1;

        line = trim(line);
        if (line.empty() || line[0] == ';' || line[0] == '#' || line[0] == '[') continue;
        size_t eq = line.find('=');
        if (eq == std::string::npos) continue;
        std::string k = lower(trim(line.substr(0, eq)));
        std::string v = trim(line.substr(eq + 1));
        count++;

        if (k == "host") c.host = v;
        else if (k == "port") c.port = parseInt(v, c.port);
        else if (k == "password") c.password = v;
        else if (k == "name") c.name = v;
        else if (k == "model_key") c.modelKey = parseU64(v, c.modelKey);
        else if (k == "hz") c.hz = parseInt(v, c.hz);
        else if (k == "interp_ms") c.interpMs = parseInt(v, c.interpMs);
        else if (k == "render_vehicle") c.renderVehicle = parseBool(v, c.renderVehicle);
        else if (k == "remote_collision") c.remoteCollision = parseBool(v, c.remoteCollision);
        else if (k == "freeze_remote") c.freezeRemote = parseBool(v, c.freezeRemote);
        else if (k == "position_native") c.positionNative = parseInt(v, c.positionNative);
        else if (k == "heading_units") {
            std::string s = lower(trim(v));
            if (s == "rad" || s == "radian" || s == "radians") c.headingUnits = 1;
            else if (s == "deg" || s == "degree" || s == "degrees") c.headingUnits = 0;
            else c.headingUnits = parseInt(v, c.headingUnits) ? 1 : 0;
        }
        else if (k == "delete_remote") c.deleteRemote = parseBool(v, c.deleteRemote);
        else if (k == "sync_anim") c.syncAnim = parseBool(v, c.syncAnim);
        else if (k == "sync_vehicle") c.syncVehicle = parseBool(v, c.syncVehicle);
        else if (k == "sync_weapon") c.syncWeapon = parseBool(v, c.syncWeapon);
        else if (k == "hud") c.hud = parseBool(v, c.hud);
        else if (k == "nametags") c.nametags = parseBool(v, c.nametags);
        else if (k == "notifications") c.notifications = parseBool(v, c.notifications);
        else if (k == "hud_scale") c.hudScale = parseInt(v, c.hudScale);
        else if (k == "menu_key") c.menuKey = v;
        else if (k == "hud_key") c.hudKey = v;
        else if (k == "servers_file") c.serversFile = v;
        else if (k == "server_list_url") c.serverListUrl = v;
        else if (k == "verbose") c.verbose = parseBool(v, c.verbose);
        else if (k == "log") c.log = parseBool(v, c.log);
        // 未知 key 靜默忽略（向前相容）
    }

    // 夾限，避免使用者填出讓插件爆掉的值
    if (c.port < 1 || c.port > 65535) c.port = 24888;
    if (c.hz < 5) c.hz = 5;
    if (c.hz > 50) c.hz = 50;
    if (c.interpMs < 0) c.interpMs = 0;
    if (c.interpMs > 500) c.interpMs = 500;
    if (c.hudScale < 50) c.hudScale = 50;
    if (c.hudScale > 200) c.hudScale = 200;
    if (c.name.empty()) c.name = "Player";
    if (c.name.size() > 24) c.name = c.name.substr(0, 24);
    return count;
}

}  // namespace cfg
