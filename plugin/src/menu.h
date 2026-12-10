// GTA6Coop — 遊戲內伺服器列表選單
//
// 用 ViceHook 的 2D overlay 繪製（drawRect / drawText），全部座標是 0..1 的視窗比例。
// 開啟時每一幀呼叫 blockGameInput(2)，只擋手把的十字鍵與 A/B —— 鍵盤必須放過去，
// 否則 ViceHook 收不到插件自己的按鍵事件，選單就動不了。
//
// 按鍵（可在 GTA6Coop.ini 改）：
//   F7        開/關選單（預設；F9 留給 LARP 的幀率面板）
//   ↑/↓ 或 W/S  選擇        PageUp/PageDown 翻頁        Home/End 頭尾
//   Enter     連線          R 重新探測                  A 手動輸入位址
//   H         快捷鍵說明    Esc 關閉
//   需要密碼的伺服器：Enter 後會跳出密碼輸入框
#pragma once
#include <windows.h>

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "serverlist.h"
#include "vh_api.h"

namespace ui {

// ---- 配色（沿用遊戲內面板的深藍黑 + 青色強調）------------------------------
static const uint32_t kDim      = 0x05090FD0u;  // 背景遮罩
static const uint32_t kPanel    = 0x0B1016F2u;
static const uint32_t kPanel2   = 0x101A24F2u;
static const uint32_t kAccent   = 0x4DC8FFFFu;
static const uint32_t kText     = 0xFFFFFFFFu;
static const uint32_t kDimText  = 0xA6B4C4FFu;
static const uint32_t kGood     = 0x6BE08AFFu;
static const uint32_t kWarn     = 0xFFC94DFFu;
static const uint32_t kBad      = 0xFF5A5AFFu;
static const uint32_t kSel      = 0x18406BFFu;
static const uint32_t kSelBar   = 0x4DC8FFFFu;
static const uint32_t kLine     = 0x22303EFFu;

struct ConnInfo {
    bool        connected = false;
    const char* stateText = "";
    const char* serverText = "";   // "host:port"
    const char* connectedHost = "";
    int         connectedPort = 0;
    int         pingMs = -1;
    int         peers = 0;
};

class Menu {
public:
    bool open = false;
    int  sel = 0;
    int  scroll = 0;
    bool help = false;

    // coop.cpp 取用的連線請求
    bool        wantConnect = false;
    std::string connectHost;
    int         connectPort = 24888;
    std::string connectPassword;

    void Toggle() {
        open = !open;
        help = false;
        inputMode = InputMode::None;
        inputBuf.clear();
    }

    void Close() {
        open = false;
        help = false;
        inputMode = InputMode::None;
        inputBuf.clear();
    }

    void ClampSelection(size_t count, int visible) {
        if (count == 0) { sel = 0; scroll = 0; return; }
        if (sel < 0) sel = 0;
        if (sel >= (int)count) sel = (int)count - 1;
        if (sel < scroll) scroll = sel;
        if (sel >= scroll + visible) scroll = sel - visible + 1;
        if (scroll < 0) scroll = 0;
    }

    // 回傳 true = 這個按鍵被選單吃掉了
    bool HandleKey(DWORD vk, size_t count, int visible) {
        if (!open) return false;

        if (inputMode != InputMode::None) {
            HandleInputKey(vk);
            return true;
        }
        if (help) {
            if (vk == VK_ESCAPE || vk == 'H') help = false;
            return true;
        }

        switch (vk) {
            case VK_UP:    case 'W': sel--; ClampSelection(count, visible); return true;
            case VK_DOWN:  case 'S': sel++; ClampSelection(count, visible); return true;
            case VK_PRIOR: sel -= visible; ClampSelection(count, visible); return true;
            case VK_NEXT:  sel += visible; ClampSelection(count, visible); return true;
            case VK_HOME:  sel = 0; ClampSelection(count, visible); return true;
            case VK_END:   sel = (int)count - 1; ClampSelection(count, visible); return true;
            case VK_RETURN:
            case VK_SPACE:
            case 'F':
                return true;   // 確認鍵（由 coop.cpp 的 TakeConnect 處理）
            case 'A': OpenInput(InputMode::Address, "輸入伺服器位址（例：1.2.3.4:24888 或 play.example.com）"); return true;
            case 'H': help = true; return true;
            case VK_ESCAPE: Close(); return true;
            default: return true;   // 選單開著時吃掉所有鍵，避免誤觸遊戲
        }
    }

    enum class InputMode { None, Address, Password };

    InputMode   inputMode = InputMode::None;
    std::string inputBuf;
    std::string inputTitle;
    std::string pendingHost;
    int         pendingPort = 24888;

    void OpenInput(InputMode mode, const std::string& title) {
        inputMode = mode;
        inputTitle = title;
        inputBuf.clear();
    }

    // Enter 是否要對「目前選中的伺服器」發起連線（含需要密碼時轉入輸入）
    void RequestConnect(const sl::Entry& e) {
        if (e.passwordRequired && e.password.empty()) {
            pendingHost = e.host;
            pendingPort = e.port;
            OpenInput(InputMode::Password, "此伺服器需要密碼：" + e.name);
            return;
        }
        connectHost = e.host;
        connectPort = e.port;
        connectPassword = e.password;
        wantConnect = true;
    }

    bool TakeConnect(std::string& host, int& port, std::string& password) {
        if (!wantConnect) return false;
        host = connectHost;
        port = connectPort;
        password = connectPassword;
        wantConnect = false;
        return true;
    }

    // ------------------------------------------------------------------ 繪製
    void Draw(sl::ServerList& list, const ConnInfo& info) {
        if (!open) return;
        if (!vh::g_api.drawRect || !vh::g_api.drawText) return;

        auto rect = [](float x, float y, float w, float h, uint32_t c) {
            vh::g_api.drawRect(x, y, w, h, c);
        };
        auto text = [](const char* s, float x, float y, float size, uint32_t c, int align) {
            vh::g_api.drawText(s, x, y, size, c, align);
        };


        // 背景遮罩
        rect(0.0f, 0.0f, 1.0f, 1.0f, kDim);

        const float x0 = 0.215f, y0 = 0.115f, w = 0.57f, h = 0.77f;
        rect(x0, y0, w, h, kPanel);
        rect(x0, y0, 0.0035f, h, kAccent);
        rect(x0 + 0.0035f, y0, w - 0.0035f, 0.0018f, kLine);

        char buf[512];
        // 標題
        text("GTA6Coop", x0 + 0.022f, y0 + 0.020f, 0.030f, kAccent, 0);
        text("伺服器列表", x0 + 0.145f, y0 + 0.023f, 0.026f, kText, 0);
        if (list.lastProbeAllAt > 0) {
            int ago = (int)((sl::NowMs() - list.lastProbeAllAt) / 1000.0);
            if (ago < 0) ago = 0;
            snprintf(buf, sizeof(buf), "%d 台 · 已探測 %d · %d 秒前",
                     (int)list.entries.size(), CountProbed(list), ago);
        } else {
            snprintf(buf, sizeof(buf), "%d 台 · 尚未探測", (int)list.entries.size());
        }
        text(buf, x0 + w - 0.024f, y0 + 0.026f, 0.016f, kDimText, 2);

        // 目前連線狀態
        snprintf(buf, sizeof(buf), "目前：%s  %s%s",
                 info.connected ? "已連線" : "未連線",
                 info.serverText ? info.serverText : "-",
                 info.connected && info.pingMs >= 0 ? "" : "");
        text(buf, x0 + 0.022f, y0 + 0.060f, 0.017f,
             info.connected ? kGood : kDimText, 0);
        if (info.connected && info.pingMs >= 0) {
            snprintf(buf, sizeof(buf), "%d ms  ·  %d 人", info.pingMs, info.peers + 1);
            text(buf, x0 + w - 0.024f, y0 + 0.060f, 0.016f, kDimText, 2);
        }

        // 選取項目的詳細資訊（伺服器自報名稱 / 運行時間）
        if (sel >= 0 && sel < (int)list.entries.size()) {
            const auto& se = list.entries[(size_t)sel];
            std::string detail;
            if (!se.serverName.empty()) detail = "選取：" + se.serverName;
            else detail = "選取：" + (se.name.empty() ? se.host : se.name);
            if (se.uptimeSec >= 0) {
                char up[48];
                snprintf(up, sizeof(up), "  ·  已運行 %d 分 %d 秒", se.uptimeSec / 60,
                         se.uptimeSec % 60);
                detail += up;
            }
            if (se.state == sl::Entry::State::Failed && !se.failReason.empty()) {
                detail += "  ·  " + se.failReason;
            }
            text(detail.c_str(), x0 + 0.022f, y0 + 0.080f, 0.0145f, kDimText, 0);
        }

        // 分隔線
        rect(x0 + 0.018f, y0 + 0.098f, w - 0.036f, 0.0012f, kLine);

        // 列表
        const int   visible = 11;
        const float rowH = 0.0425f;
        const float listTop = y0 + 0.108f;
        int n = (int)list.entries.size();
        ClampSelection((size_t)n, visible);

        if (n == 0) {
            text("清單是空的 —— 按 A 手動輸入位址，或編輯 mods\\GTA6Coop.servers",
                 x0 + 0.022f, listTop + 0.05f, 0.018f, kWarn, 0);
        }

        for (int i = 0; i < visible; i++) {
            int idx = scroll + i;
            if (idx >= n) break;
            const auto& e = list.entries[(size_t)idx];
            float ry = listTop + i * rowH;
            bool isSel = (idx == sel);

            if (isSel) {
                rect(x0 + 0.016f, ry - 0.0035f, w - 0.032f, rowH - 0.002f, kSel);
                rect(x0 + 0.016f, ry - 0.0035f, 0.003f, rowH - 0.002f, kSelBar);
            }

            // 名稱（已連線的伺服器前面加綠點）
            bool isConnected = (e.port == info.connectedPort && e.host == info.connectedHost);
            std::string nm = e.name.empty() ? (e.host + ":" + std::to_string(e.port)) : e.name;
            if (nm.size() > 26) nm = nm.substr(0, 25) + "…";
            if (isConnected) {
                text("●", x0 + 0.021f, ry + 0.004f, 0.013f, kGood, 0);
            }
            text(nm.c_str(), x0 + 0.033f, ry + 0.004f, 0.019f,
                 isConnected ? kGood : (isSel ? kText : 0xC8D6E4FFu), 0);

            // 位址
            snprintf(buf, sizeof(buf), "%s:%d", e.host.c_str(), e.port);
            text(buf, x0 + 0.245f, ry + 0.006f, 0.015f, kDimText, 0);

            // 狀態（右對齊）
            uint32_t sc = kDimText;
            std::string st = StatusText(e, sc);
            text(st.c_str(), x0 + w - 0.026f, ry + 0.005f, 0.016f, sc, 2);
        }

        // 捲軸提示
        if (n > visible) {
            snprintf(buf, sizeof(buf), "%d–%d / %d", scroll + 1,
                     (scroll + visible > n ? n : scroll + visible), n);
            text(buf, x0 + w - 0.026f, y0 + h - 0.080f, 0.014f, kDimText, 2);
        }

        // 底部提示
        const float hintY = y0 + h - 0.046f;
        rect(x0 + 0.018f, hintY - 0.010f, w - 0.036f, 0.0012f, kLine);
        if (list.AnyProbing()) {
            text("探測中…", x0 + 0.022f, hintY + 0.004f, 0.016f, kAccent, 0);
        } else {
            text("↑↓/W S 選擇 · Enter 或 F 連線 · R 重探 · A 輸入位址 · H 說明 · Esc 關閉",
                 x0 + 0.022f, hintY + 0.004f, 0.016f, kDimText, 0);
        }

        if (help) DrawHelp(rect, text);
        if (inputMode != InputMode::None) DrawInput(rect, text);
    }

private:
    static int CountProbed(sl::ServerList& list) {
        int c = 0;
        for (auto& e : list.entries) {
            if (e.state == sl::Entry::State::Done || e.state == sl::Entry::State::Failed) c++;
        }
        return c;
    }

    static std::string StatusText(const sl::Entry& e, uint32_t& color) {
        char b[96];
        switch (e.state) {
            case sl::Entry::State::Pending:
            case sl::Entry::State::Waiting:
                color = kAccent;
                return "探測中…";
            case sl::Entry::State::Failed:
                color = kBad;
                return e.failReason.empty() ? "無回應" : e.failReason;
            case sl::Entry::State::Done: {
                if (!e.reachable) { color = kBad; return "無回應"; }
                color = e.pingMs < 60 ? kGood : (e.pingMs < 140 ? kWarn : kBad);
                snprintf(b, sizeof(b), "%d/%d 人 · %d ms%s", e.players, e.maxPlayers,
                         e.pingMs, e.passwordRequired ? " · 需密碼" : "");
                return b;
            }
            default:
                color = kDimText;
                return "未探測";
        }
    }

    void HandleInputKey(DWORD vk) {
        if (vk == VK_ESCAPE) {
            inputMode = InputMode::None;
            inputBuf.clear();
            return;
        }
        if (vk == VK_BACK) {
            if (!inputBuf.empty()) {
                // 不切斷 UTF-8
                inputBuf.pop_back();
                while (!inputBuf.empty() && ((unsigned char)inputBuf.back() & 0xC0) == 0x80) {
                    inputBuf.pop_back();
                }
            }
            return;
        }
        if (vk == VK_RETURN) {
            CommitInput();
            return;
        }
        bool shift = (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;
        char c = KeyToChar(vk, shift);
        if (c && inputBuf.size() < 96) inputBuf.push_back(c);
    }

    void CommitInput() {
        if (inputMode == InputMode::Password) {
            connectHost = pendingHost;
            connectPort = pendingPort;
            connectPassword = inputBuf;
            wantConnect = true;
            inputMode = InputMode::None;
            inputBuf.clear();
            return;
        }
        if (inputMode == InputMode::Address) {
            std::string host;
            int port = 24888;
            if (sl::SplitHostPort(inputBuf, host, port)) {
                connectHost = host;
                connectPort = port;
                connectPassword.clear();
                wantConnect = true;
                inputMode = InputMode::None;
                inputBuf.clear();
            } else {
                inputTitle = "位址格式不對，請輸入 例：1.2.3.4:24888";
                inputBuf.clear();
            }
        }
    }

    static char KeyToChar(DWORD vk, bool shift) {
        if (vk >= 'A' && vk <= 'Z') {
            char c = (char)('a' + (vk - 'A'));
            return shift ? (char)(c - 32) : c;
        }
        if (vk >= '0' && vk <= '9') {
            static const char* shifted = ")!@#$%^&*(";
            return shift ? shifted[vk - '0'] : (char)vk;
        }
        if (vk >= VK_NUMPAD0 && vk <= VK_NUMPAD9) return (char)('0' + (vk - VK_NUMPAD0));
        switch (vk) {
            case VK_SPACE:      return ' ';
            case VK_OEM_PERIOD: return shift ? '>' : '.';
            case VK_OEM_COMMA:  return shift ? '<' : ',';
            case VK_OEM_MINUS:  return shift ? '_' : '-';
            case VK_OEM_PLUS:   return shift ? '+' : '=';
            case VK_OEM_2:      return shift ? '?' : '/';
            case VK_OEM_1:      return shift ? ':' : ';';
            case VK_OEM_5:      return shift ? '|' : '\\';
            case VK_OEM_4:      return shift ? '{' : '[';
            case VK_OEM_6:      return shift ? '}' : ']';
            case VK_OEM_7:      return shift ? '"' : '\'';
            default: return 0;
        }
    }

    template <typename R, typename T>
    void DrawHelp(R rect, T text) {
        const float x0 = 0.285f, y0 = 0.215f, w = 0.43f, h = 0.46f;
        rect(x0, y0, w, h, 0x0B1016FAu);
        rect(x0, y0, 0.003f, h, kAccent);
        text("快捷鍵", x0 + 0.020f, y0 + 0.020f, 0.024f, kAccent, 0);
        const char* lines[] = {
            "F7          開 / 關這個選單",
            "↑ ↓ / W S   選擇伺服器",
            "PgUp / PgDn 翻頁",
            "Enter       連線到選取的伺服器",
            "R           重新探測所有伺服器",
            "A           手動輸入位址（IP:埠）",
            "H           顯示 / 關閉本說明",
            "Esc         關閉選單",
            "",
            "F5  開關遊戲內狀態面板（HUD）",
            "F6  重新連線到目前伺服器",
            "F3  開關其他玩家的名牌",
            "F4  ViceHook 自帶選單（非本插件）",
            "",
            "伺服器清單檔案：mods\\GTA6Coop.servers",
        };
        float y = y0 + 0.062f;
        for (const char* s : lines) {
            text(s, x0 + 0.020f, y, 0.016f, kText, 0);
            y += 0.0235f;
        }
    }

    template <typename R, typename T>
    void DrawInput(R rect, T text) {
        const float x0 = 0.285f, y0 = 0.360f, w = 0.43f, h = 0.175f;
        rect(x0, y0, w, h, 0x0B1016FAu);
        rect(x0, y0, 0.003f, h, kAccent);
        text(inputTitle.c_str(), x0 + 0.020f, y0 + 0.020f, 0.017f, kText, 0);

        float boxY = y0 + 0.070f;
        rect(x0 + 0.020f, boxY, w - 0.040f, 0.045f, 0x101A24FAu);
        std::string shown = inputBuf;
        if (shown.size() > 46) shown = "…" + shown.substr(shown.size() - 45);
        text(shown.c_str(), x0 + 0.028f, boxY + 0.011f, 0.020f, kAccent, 0);
        text("Enter 確定 · Esc 取消", x0 + 0.020f, y0 + h - 0.038f, 0.015f, kDimText, 0);
    }
};

}  // namespace ui
