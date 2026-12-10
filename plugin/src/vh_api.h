// GTA6Coop — ViceHook 導出函式的執行期解析
//
// 為什麼用 GetProcAddress 而不是連結 ViceHook.lib：
//   1. 本機沒有 MSVC，只有可攜式 MinGW；不依賴 MSVC 格式的匯入庫最保險。
//   2. ViceHook 升版時符號表不變，外掛不用重新連結。
//   3. 解析失敗可以「乾淨地什麼都不做」，而不是讓整個 .asi 載入失敗。
//
// 注意：本檔案只做「找函式指標」，不呼叫任何原生函式。
#pragma once
#include <windows.h>
#include <cstdint>
#include <cstring>

// ---- 與 SDK 逐位元一致的型別（見 ViceHook SDK/inc/types.h）----------------
typedef uint64_t Any;
typedef uint32_t Hash;
typedef int VBOOL;

#pragma pack(push, 1)
struct Entity {
    uint64_t a, b;
    bool valid() const { return a != 0 || b != 0; }
    bool operator==(const Entity& o) const { return a == o.a && b == o.b; }
    bool operator!=(const Entity& o) const { return !(*this == o); }
    static Entity none() { return Entity{0, 0}; }
};

struct Vector3 {
    float x, y, z, _w;
};
#pragma pack(pop)

static_assert(sizeof(Entity) == 16, "Entity 必須是 16 bytes（2 cells）");
static_assert(sizeof(Vector3) == 16, "Vector3 必須是 16 bytes（2 cells）");

typedef Entity Ped;
typedef Entity Vehicle;
typedef Entity Object;

namespace vh {

// ---- 函式指標型別 ---------------------------------------------------------
typedef void (*fn_scriptRegister)(HMODULE, void (*)());
typedef void (*fn_scriptUnregister)(HMODULE);
typedef void (*fn_scriptWait)(DWORD);
typedef void (*fn_nativeInit)(uint64_t);
typedef void (*fn_nativePush64)(uint64_t);
typedef uint64_t* (*fn_nativeCall)();
typedef VBOOL (*fn_nativeExists)(uint64_t);
typedef VBOOL (*fn_spawnPed)(uint64_t, Vector3, float, Ped*);
typedef VBOOL (*fn_spawnVehicle)(uint64_t, Vector3, float, Vehicle*);
typedef void (*fn_drawRect)(float, float, float, float, uint32_t);
typedef void (*fn_drawText)(const char*, float, float, float, uint32_t, int);
typedef void (*fn_showNotification)(const char*);
typedef void (*fn_logLine)(const char*);
typedef uint32_t (*fn_getGameVersion)();
typedef uint32_t (*fn_getHookVersion)();
typedef void* (*fn_getGameBase)();
typedef void (*fn_keyboardHandlerRegister)(
    void (*)(DWORD key, WORD repeats, BYTE scanCode, VBOOL isExtended,
             VBOOL isWithAlt, VBOOL wasDownBefore, VBOOL isUpNow));
typedef void (*fn_blockGameInput)(uint32_t);

struct Api {
    fn_scriptRegister        scriptRegister        = nullptr;
    fn_scriptUnregister      scriptUnregister      = nullptr;
    fn_scriptWait            scriptWait            = nullptr;
    fn_nativeInit            nativeInit            = nullptr;
    fn_nativePush64          nativePush64          = nullptr;
    fn_nativeCall            nativeCall            = nullptr;
    fn_nativeExists          nativeExists          = nullptr;
    fn_spawnPed              spawnPed              = nullptr;
    fn_spawnVehicle          spawnVehicle          = nullptr;
    fn_drawRect              drawRect              = nullptr;
    fn_drawText              drawText              = nullptr;
    fn_showNotification      showNotification      = nullptr;
    fn_logLine               logLine               = nullptr;
    fn_getGameVersion        getGameVersion        = nullptr;
    fn_getHookVersion        getHookVersion        = nullptr;
    fn_getGameBase           getGameBase           = nullptr;
    fn_keyboardHandlerRegister keyboardHandlerRegister = nullptr;
    fn_blockGameInput        blockGameInput        = nullptr;

    bool loaded = false;
    bool coreOk = false;  // 呼叫 native 所需的最小集合
};

extern Api g_api;
extern HMODULE g_hookModule;

// 把本幀交還遊戲；至少在 `ms` 毫秒後回來（0 = 下一幀）。只能在 script fiber 內呼叫。
#define WAIT(ms) (vh::g_api.scriptWait(ms))

inline void* resolve(HMODULE mod, const char* name) {
    return mod ? reinterpret_cast<void*>(GetProcAddress(mod, name)) : nullptr;
}

// 檢查函式是否可用；缺失的函式名寫進 miss[]（最多 max 個）
inline int load(HMODULE hookModule, const char** miss, int max) {
    g_hookModule = hookModule;
    Api& a = g_api;
    int n = 0;
    auto need = [&](void* p, const char* name) {
        if (!p && miss && n < max) miss[n++] = name;
        return p != nullptr;
    };

    a.scriptRegister   = (fn_scriptRegister)  resolve(hookModule, "scriptRegister");
    a.scriptUnregister = (fn_scriptUnregister)resolve(hookModule, "scriptUnregister");
    a.scriptWait       = (fn_scriptWait)      resolve(hookModule, "scriptWait");
    a.nativeInit       = (fn_nativeInit)      resolve(hookModule, "nativeInit");
    a.nativePush64     = (fn_nativePush64)    resolve(hookModule, "nativePush64");
    a.nativeCall       = (fn_nativeCall)      resolve(hookModule, "nativeCall");
    a.nativeExists     = (fn_nativeExists)    resolve(hookModule, "nativeExists");
    a.spawnPed         = (fn_spawnPed)        resolve(hookModule, "spawnPed");
    a.spawnVehicle     = (fn_spawnVehicle)    resolve(hookModule, "spawnVehicle");
    a.drawRect         = (fn_drawRect)        resolve(hookModule, "drawRect");
    a.drawText         = (fn_drawText)        resolve(hookModule, "drawText");
    a.showNotification = (fn_showNotification)resolve(hookModule, "showNotification");
    a.logLine          = (fn_logLine)         resolve(hookModule, "logLine");
    a.getGameVersion   = (fn_getGameVersion)  resolve(hookModule, "getGameVersion");
    a.getHookVersion   = (fn_getHookVersion)  resolve(hookModule, "getHookVersion");
    a.getGameBase      = (fn_getGameBase)     resolve(hookModule, "getGameBase");
    a.keyboardHandlerRegister = (fn_keyboardHandlerRegister)resolve(hookModule, "keyboardHandlerRegister");
    a.blockGameInput   = (fn_blockGameInput)  resolve(hookModule, "blockGameInput");

    need((void*)a.scriptRegister, "scriptRegister");
    need((void*)a.scriptWait,     "scriptWait");
    need((void*)a.nativeInit,     "nativeInit");
    need((void*)a.nativePush64,   "nativePush64");
    need((void*)a.nativeCall,     "nativeCall");

    a.loaded = (hookModule != nullptr);
    a.coreOk = a.loaded && a.scriptRegister && a.scriptWait && a.nativeInit &&
               a.nativePush64 && a.nativeCall;
    return n;
}

}  // namespace vh
