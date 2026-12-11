// GTA6Coop — 伺服器清單 + 延遲探測
//
// 讓玩家在遊戲內選擇要連哪一台伺服器（自己的、朋友的、別人的）。
//
// 清單來源：mods\GTA6Coop.servers（純文字，一行一台）
//   名稱 | host:port | 密碼(可空)
//   # 開頭是註解
//
// 探測用「不加入也能問」的 INFO_REQ/INFO_RES 封包（見 docs/PROTOCOL.md §2.9），
// 不會在對方伺服器留下幽靈玩家。
#pragma once
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

namespace sl {

struct Entry {
    std::string name;       // 顯示名稱
    std::string host;       // 位址（IP 或網域）
    int         port = 24888;
    std::string password;   // 清單內建的密碼（可空）

    // 探測結果
    enum class State { Idle, Pending, Waiting, Done, Failed, Unsupported };
    State       state = State::Idle;
    bool        reachable = false;
    int         pingMs = -1;
    int         players = -1;
    int         maxPlayers = -1;
    bool        passwordRequired = false;
    std::string serverName;      // 伺服器自報名稱
    int         uptimeSec = -1;
    std::string failReason;

    // 內部
    sockaddr_in addr{};
    bool        resolved = false;
    uint32_t    nonce = 0;
    double      sentAt = 0;
    double      deadline = 0;
    int         tries = 0;
};

inline void Trim(std::string& s) {
    size_t b = 0, e = s.size();
    while (b < e && (unsigned char)s[b] <= ' ') b++;
    while (e > b && (unsigned char)s[e - 1] <= ' ') e--;
    if (b > 0 || e < s.size()) s = s.substr(b, e - b);
}

inline bool SplitHostPort(const std::string& in, std::string& host, int& port) {
    std::string s = in;
    Trim(s);
    if (s.empty()) return false;

    // [IPv6]:port 或 [IPv6]
    if (s.front() == '[') {
        size_t close = s.find(']');
        if (close == std::string::npos) return false;
        host = s.substr(1, close - 1);
        if (close + 1 < s.size()) {
            if (s[close + 1] != ':') return false;
            std::string p = s.substr(close + 2);
            if (p.empty()) return false;
            for (char c : p) if (c < '0' || c > '9') return false;
            int v = atoi(p.c_str());
            if (v < 1 || v > 65535) return false;
            port = v;
        } else {
            port = 24888;
        }
        return !host.empty();
    }

    // 未加方括號但含有 2 個以上 ':' → 視為純 IPv6 位址（用預設埠）
    int colons = 0;
    for (char c : s) if (c == ':') colons++;
    if (colons >= 2) { host = s; port = 24888; return true; }

    size_t colon = s.rfind(':');
    if (colon != std::string::npos && colon + 1 < s.size()) {
        std::string p = s.substr(colon + 1);
        bool digits = !p.empty();
        for (char c : p) if (c < '0' || c > '9') { digits = false; break; }
        if (digits) {
            int v = atoi(p.c_str());
            if (v < 1 || v > 65535) return false;
            host = s.substr(0, colon);
            port = v;
            Trim(host);
            return !host.empty();
        }
    }
    host = s;
    port = 24888;
    return true;
}

// 顯示用：IPv6 要加方括號，否則 host:port 會有歧義
inline std::string HostPortText(const std::string& host, int port) {
    std::string h = host;
    if (h.find(':') != std::string::npos && (h.empty() || h.front() != '[')) h = "[" + h + "]";
    return h + ":" + std::to_string(port);
}

inline double NowMs() { return (double)GetTickCount64(); }

class ServerList {
public:
    std::vector<Entry> entries;
    double lastProbeAllAt = 0;
    int    lastProbeCount = 0;

    // ---------------------------------------------------------------- 檔案
    int Load(const std::string& path) {
        entries.clear();
        FILE* f = fopen(path.c_str(), "rb");
        if (!f) return 0;
        std::string text;
        char buf[4096];
        size_t n;
        while ((n = fread(buf, 1, sizeof(buf), f)) > 0) text.append(buf, n);
        fclose(f);
        if (text.size() >= 3 && (unsigned char)text[0] == 0xEF &&
            (unsigned char)text[1] == 0xBB && (unsigned char)text[2] == 0xBF) {
            text = text.substr(3);
        }

        size_t pos = 0;
        while (pos <= text.size()) {
            size_t nl = text.find('\n', pos);
            std::string line = text.substr(pos, (nl == std::string::npos ? text.size() : nl) - pos);
            pos = (nl == std::string::npos) ? text.size() + 1 : nl + 1;
            Trim(line);
            if (line.empty() || line[0] == '#' || line[0] == ';') continue;

            // 名稱 | 位址 | 密碼
            std::vector<std::string> parts;
            size_t start = 0;
            while (true) {
                size_t bar = line.find('|', start);
                if (bar == std::string::npos) { parts.push_back(line.substr(start)); break; }
                parts.push_back(line.substr(start, bar - start));
                start = bar + 1;
            }
            for (auto& p : parts) Trim(p);

            Entry e;
            if (parts.size() == 1) {
                std::string host; int port = 24888;
                if (!SplitHostPort(parts[0], host, port)) continue;
                e.name = HostPortText(host, port);
                e.host = host; e.port = port;
            } else {
                e.name = parts[0];
                std::string host; int port = 24888;
                if (!SplitHostPort(parts[1], host, port)) continue;
                e.host = host; e.port = port;
                if (parts.size() >= 3) e.password = parts[2];
                if (e.name.empty()) e.name = HostPortText(e.host, e.port);
            }
            if (entries.size() >= 64) break;
            entries.push_back(e);
        }
        ResolveAll();
        return (int)entries.size();
    }

    void Add(const std::string& host, int port, const std::string& password,
             const std::string& name) {
        for (auto& e : entries) {
            if (e.host == host && e.port == port) {
                e.password = password;
                if (!name.empty()) e.name = name;
                Resolve(e);
                return;
            }
        }
        Entry e;
        e.name = name.empty() ? HostPortText(host, port) : name;
        e.host = host;
        e.port = port;
        e.password = password;
        Resolve(e);
        entries.push_back(e);
    }

    int IndexOf(const std::string& host, int port) const {
        for (size_t i = 0; i < entries.size(); i++) {
            if (entries[i].host == host && entries[i].port == port) return (int)i;
        }
        return -1;
    }

    // ---------------------------------------------------------------- DNS
    void ResolveAll() { for (auto& e : entries) Resolve(e); }

    void Resolve(Entry& e) {
        e.resolved = false;
        memset(&e.addr, 0, sizeof(e.addr));
        addrinfo hints{};
        hints.ai_family = AF_INET;
        hints.ai_socktype = SOCK_DGRAM;
        addrinfo* res = nullptr;
        std::string portStr = std::to_string(e.port);
        if (getaddrinfo(e.host.c_str(), portStr.c_str(), &hints, &res) != 0 || !res) {
            e.failReason = "無法解析位址";
            e.state = Entry::State::Failed;
            return;
        }
        memcpy(&e.addr, res->ai_addr, sizeof(sockaddr_in));
        freeaddrinfo(res);
        e.resolved = true;
        if (e.state == Entry::State::Failed) e.state = Entry::State::Idle;
        e.failReason.clear();
    }

    // ---------------------------------------------------------------- 探測
    bool EnsureSocket() {
        if (sock_ != INVALID_SOCKET) return true;
        WSADATA wsa{};
        if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) return false;
        wsa_ = true;
        sock_ = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
        if (sock_ == INVALID_SOCKET) return false;
        u_long nb = 1;
        ioctlsocket(sock_, FIONBIO, &nb);
        sockaddr_in local{};
        local.sin_family = AF_INET;
        local.sin_addr.s_addr = INADDR_ANY;
        local.sin_port = 0;
        bind(sock_, (sockaddr*)&local, sizeof(local));
        return true;
    }

    void StartProbeAll() {
        if (!EnsureSocket()) return;
        lastProbeAllAt = NowMs();
        lastProbeCount = 0;
        for (auto& e : entries) {
            if (!e.resolved) {
                Resolve(e);
                if (!e.resolved) { e.state = Entry::State::Failed; continue; }
            }
            e.state = Entry::State::Pending;
            e.tries = 0;
            e.sentAt = 0;
            e.deadline = 0;
            e.pingMs = -1;
            e.nonce = (uint32_t)(GetTickCount64() * 2654435761u) ^ (uint32_t)(size_t)&e;
            if (e.nonce == 0) e.nonce = 1;
        }
    }

    void StartProbe(int index) {
        if (index < 0 || index >= (int)entries.size()) return;
        if (!EnsureSocket()) return;
        Entry& e = entries[index];
        if (!e.resolved) Resolve(e);
        e.state = e.resolved ? Entry::State::Pending : Entry::State::Failed;
        e.tries = 0;
        e.pingMs = -1;
        e.nonce = (uint32_t)(GetTickCount64() * 2654435761u) ^ (uint32_t)(size_t)&e;
        if (e.nonce == 0) e.nonce = 1;
    }

    // 每幀呼叫
    void Pump() {
        if (!EnsureSocket()) return;
        double now = NowMs();

        // 送包
        for (auto& e : entries) {
            if (e.state != Entry::State::Pending) continue;
            if (e.tries >= 2) { e.state = Entry::State::Failed; e.failReason = "沒有回應"; continue; }
            SendInfoReq(e, now);
            e.tries++;
            e.state = Entry::State::Waiting;
            e.deadline = now + 1200.0;
        }

        // 收包
        uint8_t buf[600];
        for (int i = 0; i < 32; i++) {
            sockaddr_in from{};
            int fromLen = sizeof(from);
            int n = recvfrom(sock_, (char*)buf, sizeof(buf), 0, (sockaddr*)&from, &fromLen);
            if (n <= 0) break;
            HandleInfoRes(buf, (size_t)n, now);
        }

        // 逾時
        for (auto& e : entries) {
            if (e.state != Entry::State::Waiting) continue;
            if (now > e.deadline) {
                e.state = (e.tries >= 2) ? Entry::State::Failed : Entry::State::Pending;
                if (e.state == Entry::State::Failed) e.failReason = "沒有回應";
            }
        }
    }

    bool AnyProbing() const {
        for (const auto& e : entries) {
            if (e.state == Entry::State::Pending || e.state == Entry::State::Waiting) return true;
        }
        return false;
    }

    // 把手動加入的伺服器寫回清單檔（失敗就算了，不影響連線）
    bool AppendToFile(const std::string& path, const Entry& e) {
        FILE* f = fopen(path.c_str(), "ab");
        if (!f) return false;
        fprintf(f, "%s | %s:%d | %s\r\n", e.name.c_str(), e.host.c_str(), e.port,
                e.password.c_str());
        fclose(f);
        return true;
    }

    int ReachableCount() const {
        int c = 0;
        for (const auto& e : entries) if (e.reachable) c++;
        return c;
    }

    void Close() {
        if (sock_ != INVALID_SOCKET) { closesocket(sock_); sock_ = INVALID_SOCKET; }
        if (wsa_) { WSACleanup(); wsa_ = false; }
    }

private:
    void SendInfoReq(Entry& e, double now) {
        // INFO_REQ：8 header + u32 nonce
        uint8_t buf[16];
        uint32_t magic = 0x50433647u;
        memcpy(buf + 0, &magic, 4);
        buf[4] = 1;      // version
        buf[5] = 0x0A;   // INFO_REQ
        buf[6] = 0; buf[7] = 0;
        memcpy(buf + 8, &e.nonce, 4);
        sendto(sock_, (const char*)buf, 12, 0, (sockaddr*)&e.addr, sizeof(e.addr));
        e.sentAt = now;
    }

    void HandleInfoRes(const uint8_t* buf, size_t n, double now) {
        if (n < 8) return;
        uint32_t magic = 0;
        memcpy(&magic, buf, 4);
        if (magic != 0x50433647u) return;
        if (buf[4] != 1 || buf[5] != 0x0B) return;
        if (n < 26) return;

        uint32_t nonce = 0;
        memcpy(&nonce, buf + 8, 4);

        Entry* target = nullptr;
        for (auto& e : entries) {
            if (e.nonce == nonce && (e.state == Entry::State::Waiting || e.state == Entry::State::Pending)) {
                target = &e;
                break;
            }
        }
        if (!target) return;

        target->players = buf[16];
        target->maxPlayers = buf[17];
        uint16_t hz = 0;
        memcpy(&hz, buf + 18, 2);
        (void)hz;
        target->passwordRequired = buf[20] != 0;
        uint8_t nameLen = buf[21];
        size_t off = 22;
        if (off + nameLen + 4 > n) { target->state = Entry::State::Failed; return; }
        target->serverName.assign((const char*)buf + off, nameLen);
        off += nameLen;
        uint32_t uptime = 0;
        memcpy(&uptime, buf + off, 4);
        target->uptimeSec = (int)uptime;

        target->reachable = true;
        target->state = Entry::State::Done;
        target->pingMs = (int)(now - target->sentAt);
        if (target->pingMs < 0) target->pingMs = 0;
    }

    SOCKET sock_ = INVALID_SOCKET;
    bool   wsa_ = false;
};

}  // namespace sl
