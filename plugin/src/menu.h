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

// ---- 配色 ----------------------------------------------------------------
// 刻意壓低飽和度：近黑面板 + 灰階層次 + 單一暖琥珀強調色。
// 遊戲內的字與方塊都沒有反鋸齒修飾，顏色越收斂，看起來越像手畫的 HUD。
static const uint32_t kDim      = 0x05070BD8u;  // 背景遮罩
static const uint32_t kPanel    = 0x0A0D12F5u;  // 面板底
static const uint32_t kPanel2   = 0x0F131AF5u;  // 表頭底
static const uint32_t kAccent   = 0xE0B45CFFu;  // 琥珀：選取 / 進行中
static const uint32_t kText     = 0xE8EDF2FFu;
static const uint32_t kDimText  = 0x9AA7B4FFu;
static const uint32_t kFaint    = 0x66707BFFu;  // 更弱的說明文字
static const uint32_t kGood     = 0x7FD8A0FFu;  // 已連線（去飽和綠）
static const uint32_t kWarn     = 0xE8C06AFFu;
static const uint32_t kBad      = 0xE4736AFFu;
static const uint32_t kSel      = 0x1A2129FFu;  // 選取列底
static const uint32_t kSelBar   = 0xE0B45CFFu;  // 選取列左緣
static const uint32_t kLine     = 0x2A313AFFu;  // 主要分割線
static const uint32_t kHair     = 0xFFFFFF12u;  // 列與列之間的細線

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
    // 版面刻意做「工程儀表」：表頭 + 三欄（名稱 / 位址 / 狀態），列與列之間只有
    // 一條細線，選取列是淡底 + 1.5px 琥珀左緣。沒有漸層、沒有光暈、沒有裝飾亮條。
    void Draw(sl::ServerList& list, const ConnInfo& info) {
        if (!open) return;
        if (!vh::g_api.drawRect || !vh::g_api.drawText) return;

        auto rect = [](float x, float y, float w, float h, uint32_t c) {
            vh::g_api.drawRect(x, y, w, h, c);
        };
        auto text = [](const char* s, float x, float y, float size, uint32_t c, int align) {
            vh::g_api.drawText(s, x, y, size, c, align);
        };

        rect(0.0f, 0.0f, 1.0f, 1.0f, kDim);

        const float x0 = 0.215f, y0 = 0.105f, w = 0.57f, h = 0.79f;
        const float pad = 0.022f;
        const float right = x0 + w - pad;

        rect(x0, y0, w, h, kPanel);

        char buf[512];

        // ---- 表頭 ----
        rect(x0, y0, w, 0.040f, kPanel2);
        rect(x0, y0 + 0.040f, w, 0.0012f, kLine);
        text("伺服器", x0 + pad, y0 + 0.010f, 0.0215f, kText, 0);
        if (info.connected) {
            const char* st = (info.stateText && info.stateText[0]) ? info.stateText : "已連線";
            text(st, right, y0 + 0.0135f, 0.0150f, kGood, 2);
        } else {
            text("未連線", right, y0 + 0.0135f, 0.0150f, kFaint, 2);
        }

        // ---- 連線列 ----
        float y = y0 + 0.050f;
        if (info.connected) {
            snprintf(buf, sizeof(buf), "%s:%d", info.connectedHost, info.connectedPort);
            text(buf, x0 + pad, y, 0.0140f, kDimText, 0);
            if (info.pingMs >= 0) {
                snprintf(buf, sizeof(buf), "%d ms · %d 人", info.pingMs, info.peers + 1);
            } else {
                snprintf(buf, sizeof(buf), "%d 人", info.peers + 1);
            }
            text(buf, right, y, 0.0140f, kDimText, 2);
        } else {
            text("從下面的清單選一台，或按 A 直接輸入位址", x0 + pad, y, 0.0140f, kFaint, 0);
        }

        // ---- 探測狀態 ----
        int total = (int)list.entries.size();
        int probed = CountProbed(list);
        y += 0.021f;
        snprintf(buf, sizeof(buf), "%d 台 · 已探測 %d", total, probed);
        text(buf, x0 + pad, y, 0.0130f, kFaint, 0);
        if (list.AnyProbing()) {
            text("探測中", right, y, 0.0130f, kAccent, 2);
        } else if (list.lastProbeAllAt > 0) {
            int ago = (int)((sl::NowMs() - list.lastProbeAllAt) / 1000.0);
            if (ago < 0) ago = 0;
            snprintf(buf, sizeof(buf), "%d 秒前", ago);
            text(buf, right, y, 0.0130f, kFaint, 2);
        }

        // ---- 欄位表頭 ----
        const float colName = x0 + 0.030f;
        const float colAddr = x0 + 0.255f;
        const float colState = right - 0.002f;
        const float listTop = y0 + 0.108f;
        y = listTop - 0.016f;
        text("名稱", colName, y, 0.0115f, kFaint, 0);
        text("位址", colAddr, y, 0.0115f, kFaint, 0);
        text("狀態", colState, y, 0.0115f, kFaint, 2);
        rect(x0 + pad, listTop - 0.006f, w - pad * 2.0f, 0.0010f, kLine);

        // ---- 清單 ----
        const int   visible = 12;
        const float rowH = 0.038f;
        int n = total;
        ClampSelection((size_t)n, visible);

        if (n == 0) {
            text("清單是空的", x0 + pad, listTop + 0.060f, 0.0175f, kText, 0);
            text("按 A 手動輸入位址，或編輯 mods\\GTA6Coop.servers 後按 R 重新載入",
                 x0 + pad, listTop + 0.086f, 0.0140f, kDimText, 0);
        }

        for (int i = 0; i < visible; i++) {
            int idx = scroll + i;
            if (idx >= n) break;
            const auto& e = list.entries[(size_t)idx];
            float ry = listTop + (float)i * rowH;
            bool isSel = (idx == sel);

            if (isSel) {
                rect(x0 + 0.014f, ry - 0.002f, w - 0.028f, rowH - 0.003f, kSel);
                rect(x0 + 0.014f, ry - 0.002f, 0.0018f, rowH - 0.003f, kSelBar);
            }
            // 列尾細線（最後一列不畫）
            if (i < visible - 1 && idx + 1 < n) {
                rect(x0 + pad, ry + rowH - 0.0065f, w - pad * 2.0f, 0.0008f, kHair);
            }

            bool isConnected = (e.port == info.connectedPort && e.host == info.connectedHost);
            std::string nm = e.name.empty() ? (e.host + ":" + std::to_string(e.port)) : e.name;
            if (nm.size() > 22) nm = nm.substr(0, 21) + "…";

            float ty = ry + 0.008f;
            // 已連線：名稱前放一個實心小方塊，不用 emoji、不用彩色圓點
            if (isConnected) {
                rect(colName - 0.012f, ty + 0.0052f, 0.0045f, 0.0045f, kGood);
            }
            text(nm.c_str(), colName, ty, 0.0165f,
                 isConnected ? kText : (isSel ? kText : kDimText), 0);

            std::string addr = e.host + ":" + std::to_string(e.port);
            if (addr.size() > 24) addr = addr.substr(0, 23) + "…";
            text(addr.c_str(), colAddr, ty + 0.001f, 0.0130f, kFaint, 0);

            uint32_t sc = kDimText;
            std::string st = StatusText(e, sc);
            text(st.c_str(), colState, ty + 0.0005f, 0.0145f, isSel ? sc : sc, 2);
        }

        // ---- 捲軸（細，貼右緣）----
        if (n > visible) {
            float trackTop = listTop;
            float trackH = rowH * (float)visible - 0.010f;
            rect(x0 + w - 0.0075f, trackTop, 0.0018f, trackH, kHair);
            float thumbH = trackH * (float)visible / (float)n;
            if (thumbH < 0.012f) thumbH = 0.012f;
            float maxScroll = (float)(n - visible);
            float p = maxScroll > 0.0f ? (float)scroll / maxScroll : 0.0f;
            rect(x0 + w - 0.0075f, trackTop + (trackH - thumbH) * p, 0.0018f, thumbH, kDimText);
            snprintf(buf, sizeof(buf), "%d–%d / %d", scroll + 1,
                     (scroll + visible > n ? n : scroll + visible), n);
            text(buf, right, y0 + h - 0.062f, 0.0125f, kFaint, 2);
        }

        // ---- 選取項目的補充資訊（只放需要知道的）----
        if (sel >= 0 && sel < n) {
            const auto& se = list.entries[(size_t)sel];
            std::string d;
            if (se.state == sl::Entry::State::Failed && !se.failReason.empty()) {
                d = se.failReason;
            } else if (se.uptimeSec >= 0) {
                char up[64];
                snprintf(up, sizeof(up), "已運行 %d 分 %d 秒", se.uptimeSec / 60, se.uptimeSec % 60);
                d = up;
            }
            if (!d.empty()) {
                text(d.c_str(), x0 + pad, y0 + h - 0.062f, 0.0125f, kDimText, 0);
            }
        }

        // ---- 底部提示 ----
        const float hintY = y0 + h - 0.030f;
        rect(x0 + pad, hintY - 0.009f, w - pad * 2.0f, 0.0010f, kLine);
        text("↑↓ 選擇　Enter 連線　R 重探　Esc 關閉", x0 + pad, hintY, 0.0130f, kDimText, 0);
        text("A 位址　H 說明", right, hintY, 0.0130f, kFaint, 2);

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
