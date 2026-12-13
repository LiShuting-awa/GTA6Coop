// GTA6Coop — UDP 傳輸與封包編解碼（對應 docs/PROTOCOL.md v1）
#pragma once
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <cstdint>
#include <cstring>
#include <string>

namespace proto {

constexpr uint32_t kMagic   = 0x50433647u;  // "G6CP" little-endian
constexpr uint8_t  kVersion = 2;
constexpr size_t   kMaxPacket = 1200;

enum Type : uint8_t {
    HELLO = 0x01, WELCOME = 0x02, REJECT = 0x03, STATE = 0x04,
    SNAPSHOT = 0x05, BYE = 0x06, PING = 0x07, PONG = 0x08, CHAT = 0x09,
};

enum Reject : uint8_t {
    R_FULL = 1, R_VERSION = 2, R_PASSWORD = 3, R_NAME = 4, R_BANNED = 5, R_OTHER = 6,
};

enum Flags : uint8_t {
    F_IN_VEHICLE = 1u << 0,
    F_DEAD       = 1u << 1,
    F_ON_FOOT    = 1u << 2,
    F_IN_AIR     = 1u << 3,
};

inline uint32_t fnv1a32(const std::string& s) {
    uint32_t h = 0x811C9DC5u;
    for (unsigned char c : s) { h ^= c; h *= 0x01000193u; }
    return h;
}

// ---- 寫入 -----------------------------------------------------------------
class Writer {
public:
    explicit Writer(uint8_t type) : len_(8), n_(8), type_(type) {}
    void u8(uint8_t v)   { put(&v, 1); }
    void u16(uint16_t v) { put(&v, 2); }
    void u32(uint32_t v) { put(&v, 4); }
    void u64(uint64_t v) { put(&v, 8); }
    void f32(float v)    { put(&v, 4); }
    void bytes(const void* p, size_t n) { put(p, n); }
    void str8(const std::string& s) {
        uint8_t n = (uint8_t)(s.size() > 255 ? 255 : s.size());
        u8(n);
        bytes(s.data(), n);
    }
    const uint8_t* data() const { return buf_; }
    size_t size() const { return len_; }
    bool ok() const { return ok_; }

    // 補上標頭
    const uint8_t* finish() {
        uint32_t m = kMagic;
        std::memcpy(buf_ + 0, &m, 4);
        buf_[4] = kVersion;
        buf_[5] = type_;
        buf_[6] = 0; buf_[7] = 0;
        return buf_;
    }

private:
    void put(const void* p, size_t n) {
        if (len_ + n > sizeof(buf_)) { ok_ = false; return; }
        std::memcpy(buf_ + len_, p, n);
        len_ += n;
    }
    uint8_t buf_[kMaxPacket];
    size_t  len_;
    size_t  n_;
    uint8_t type_;
    bool    ok_ = true;
};

// ---- 讀取 -----------------------------------------------------------------
class Reader {
public:
    Reader(const uint8_t* data, size_t len) : p_(data), len_(len), off_(8) {}

    bool headerOk() const {
        if (len_ < 8) return false;
        uint32_t m;
        std::memcpy(&m, p_, 4);
        return m == kMagic && p_[4] == kVersion;
    }
    uint8_t type() const { return len_ >= 6 ? p_[5] : 0; }
    bool ok() const { return ok_; }
    size_t remaining() const { return ok_ && off_ <= len_ ? len_ - off_ : 0; }

    uint8_t u8()   { uint8_t v = 0;  get(&v, 1); return v; }
    uint16_t u16() { uint16_t v = 0; get(&v, 2); return v; }
    uint32_t u32() { uint32_t v = 0; get(&v, 4); return v; }
    uint64_t u64() { uint64_t v = 0; get(&v, 8); return v; }
    float f32()    { float v = 0;    get(&v, 4); return v; }
    void bytes(void* out, size_t n) { get(out, n); }
    // 讀長度前綴字串；maxLen 上限保護
    std::string str8(size_t maxLen = 255) {
        uint8_t n = u8();
        if (!ok_ || n > maxLen || remaining() < n) { ok_ = false; return std::string(); }
        std::string s((const char*)(p_ + off_), n);
        off_ += n;
        return s;
    }

private:
    void get(void* out, size_t n) {
        if (!ok_ || off_ + n > len_) { ok_ = false; return; }
        std::memcpy(out, p_ + off_, n);
        off_ += n;
    }
    const uint8_t* p_;
    size_t len_;
    size_t off_;
    bool ok_ = true;
};

}  // namespace proto

// ---- UDP 連線（connected socket：只收伺服器來的封包）---------------------
class UdpNet {
public:
    bool start(const std::string& host, int port, std::string& err) {
        stop();
        WSADATA wsa{};
        if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) { err = "WSAStartup 失敗"; return false; }
        wsa_ = true;

        // IPv4 / IPv6 都支援：getaddrinfo 給 AF_UNSPEC，再依位址字面挑偏好。
        // 位址若寫成 [::1]，先去掉方括號（getaddrinfo 不收方括號）。
        std::string hostOnly = host;
        if (hostOnly.size() >= 2 && hostOnly.front() == '[' && hostOnly.back() == ']') {
            hostOnly = hostOnly.substr(1, hostOnly.size() - 2);
        }
        const bool wantV6 = hostOnly.find(':') != std::string::npos;

        addrinfo hints{};
        hints.ai_family = AF_UNSPEC;
        hints.ai_socktype = SOCK_DGRAM;
        hints.ai_protocol = IPPROTO_UDP;
        addrinfo* res = nullptr;
        char portStr[16];
        snprintf(portStr, sizeof(portStr), "%d", port);
        if (getaddrinfo(hostOnly.c_str(), portStr, &hints, &res) != 0 || !res) {
            err = "無法解析主機: " + host;
            return false;
        }
        // 挑第一個符合偏好的結果（IPv6 位址優先 IPv6；其餘優先 IPv4）
        addrinfo* pick = nullptr;
        for (addrinfo* ai = res; ai; ai = ai->ai_next) {
            if (wantV6 ? (ai->ai_family == AF_INET6) : (ai->ai_family == AF_INET)) { pick = ai; break; }
        }
        if (!pick) pick = res;

        sock_ = socket(pick->ai_family, pick->ai_socktype, pick->ai_protocol);
        if (sock_ == INVALID_SOCKET) {
            freeaddrinfo(res);
            err = "建立 socket 失敗";
            return false;
        }
        // 連上（UDP connect 只設定預設對端，不會發包）
        if (connect(sock_, pick->ai_addr, (int)pick->ai_addrlen) != 0) {
            freeaddrinfo(res);
            err = "connect 失敗（伺服器位址不可達？）";
            return false;
        }
        family_ = pick->ai_family;
        freeaddrinfo(res);

        u_long nonblocking = 1;
        ioctlsocket(sock_, FIONBIO, &nonblocking);
        int sndbuf = 64 * 1024, rcvbuf = 1024 * 1024;
        setsockopt(sock_, SOL_SOCKET, SO_SNDBUF, (const char*)&sndbuf, sizeof(sndbuf));
        setsockopt(sock_, SOL_SOCKET, SO_RCVBUF, (const char*)&rcvbuf, sizeof(rcvbuf));
        return true;
    }

    void stop() {
        if (sock_ != INVALID_SOCKET) { closesocket(sock_); sock_ = INVALID_SOCKET; }
        if (wsa_) { WSACleanup(); wsa_ = false; }
    }

    bool sendPacket(const void* data, size_t len) {
        if (sock_ == INVALID_SOCKET) return false;
        int n = send(sock_, (const char*)data, (int)len, 0);
        return n == (int)len;
    }

    // 回傳 >=0 = 收到的位元組數；-1 = 沒有資料/已關閉
    int recvPacket(uint8_t* out, size_t cap) {
        if (sock_ == INVALID_SOCKET) return -1;
        int n = recv(sock_, (char*)out, (int)cap, 0);
        if (n <= 0) return -1;
        return n;
    }

    bool ready() const { return sock_ != INVALID_SOCKET; }
    // AF_INET / AF_INET6（給日誌與選單顯示用）
    int  family() const { return family_; }

private:
    SOCKET sock_ = INVALID_SOCKET;
    bool   wsa_ = false;
    int    family_ = AF_UNSPEC;
};
