// GTA6Coop — 需要的 native 封裝（含 64-bit model key 修正）
//
// 為什麼不直接用 SDK 的 natives.h：
//   1. natives.h 依賴 vh::invoke，而它要連結 ViceHook.lib；本外掛走執行期解析。
//   2. natives.h 把 model 參數/回傳宣告成 32-bit `Hash`，但 GTA VI 的 model key 是
//      64-bit（見 ViceHook docs/SPAWNING.md §2.3：玩家 key = 0x6B13B6B43F959856）。
//      這裡一律用原始 nativeCall 取/傳完整 64 位。
//
// 每個 id 後面的 natives.h:LNNNN 是它在 ViceHook SDK 標頭裡的實際行號，
// 方便日後對照與驗證。
#pragma once
#include "vh_api.h"

namespace nv {

// ---- 參數推入（每個 native 引數是 1 或 2 個 8-byte cell）------------------
inline void pushArg(const Entity& e) {
    vh::g_api.nativePush64(e.a);
    vh::g_api.nativePush64(e.b);
}
inline void pushArg(const Vector3& v) {
    uint64_t c[2];
    std::memcpy(c, &v, sizeof(c));
    vh::g_api.nativePush64(c[0]);
    vh::g_api.nativePush64(c[1]);
}
template <typename T>
inline void pushArg(const T& v) {
    static_assert(sizeof(T) <= 8, "單一引數最多兩個 cell；Entity/Vector3 已有重載");
    uint64_t c = 0;
    std::memcpy(&c, &v, sizeof(T));
    vh::g_api.nativePush64(c);
}

// ---- 通用呼叫 -------------------------------------------------------------
template <typename R, typename... A>
inline R call(uint64_t id, A... args) {
    vh::g_api.nativeInit(id);
    (pushArg(args), ...);
    uint64_t* ret = vh::g_api.nativeCall();
    if constexpr (std::is_void_v<R>) {
        return;
    } else if constexpr (std::is_same_v<R, Entity>) {
        Entity e{};
        std::memcpy(&e, ret, sizeof(e));
        return e;
    } else if constexpr (std::is_same_v<R, Vector3>) {
        Vector3 v{};
        std::memcpy(&v, ret, sizeof(v));
        return v;
    } else {
        R out{};
        std::memcpy(&out, ret, sizeof(R));
        return out;
    }
}

// ---- 玩家 -----------------------------------------------------------------
// natives.h:L4902
inline Entity PLAYER_PED_ID() { return call<Entity>(0x6471F11FF69D8A77ull); }

// ---- 實體：讀 --------------------------------------------------------------
// natives.h:L990
inline Vector3 GET_ENTITY_COORDS(Entity e, bool alive) {
    return call<Vector3>(0x6C660BB25792A0F9ull, e, (VBOOL)alive);
}
// natives.h:L994
inline float GET_ENTITY_HEADING(Entity e) { return call<float>(0x91D0AAF83DCF226Aull, e); }
// natives.h:L1020
inline float GET_ENTITY_SPEED(Entity e) { return call<float>(0x5ACC207E04945AEFull, e); }
// natives.h:L996
inline int GET_ENTITY_HEALTH(Entity e) { return call<int>(0x158C3F087DC97878ull, e); }
// natives.h:L1006 — 標頭宣告回傳 Hash(u32) 是錯的；這裡取回完整 64-bit model key
inline uint64_t GET_ENTITY_MODEL_KEY(Entity e) { return call<uint64_t>(0x6DEF2C9A2589560Cull, e); }
// natives.h:L966
inline bool DOES_ENTITY_EXIST(Entity e) { return call<VBOOL>(0xD1F0E9882BD42914ull, e) != 0; }
// natives.h:L1082
inline bool IS_ENTITY_DEAD(Entity e) { return call<VBOOL>(0x18AFB44582A4E077ull, e) != 0; }
// natives.h:L1084
inline bool IS_ENTITY_IN_AIR(Entity e) { return call<VBOOL>(0xB68DFF497791C813ull, e) != 0; }
// natives.h:L3531
inline bool IS_PED_DEAD_OR_DYING(Entity e, bool p1) {
    return call<VBOOL>(0x7736AFC7CCE82124ull, e, (VBOOL)p1) != 0;
}

// ---- 實體：寫 --------------------------------------------------------------
// natives.h:L1150 — 參數語意（依 GTA 慣例）：(entity, pos, alive, deadFlag, ragdollFlag, clearArea, radius)
inline void SET_ENTITY_COORDS(Entity e, Vector3 p, bool alive, bool deadFlag,
                              bool ragdoll, bool clearArea, float radius) {
    call<void>(0xF9F5FD94F97BC258ull, e, p, (VBOOL)alive, (VBOOL)deadFlag,
               (VBOOL)ragdoll, (VBOOL)clearArea, radius);
}
// natives.h:L1152 — (entity, pos, resetX, resetY, resetZ, ?)：不套用地面/高度偏移，位置最直接
inline void SET_ENTITY_COORDS_NO_OFFSET(Entity e, Vector3 p, bool xAxis, bool yAxis,
                                        bool zAxis, float radius) {
    call<void>(0x53E25C7ADC65CCAEull, e, p, (VBOOL)xAxis, (VBOOL)yAxis, (VBOOL)zAxis, radius);
}
// natives.h:L1158
inline void SET_ENTITY_HEADING(Entity e, float h) { call<void>(0xBA3B9AE430D463F9ull, e, h); }
// natives.h:L1162
inline void SET_ENTITY_INVINCIBLE(Entity e, bool on) {
    call<void>(0x3BD903475A3C78C9ull, e, (VBOOL)on);
}
// natives.h:L1146
inline void SET_ENTITY_COLLISION(Entity e, bool b0, bool b1, bool b2) {
    call<void>(0xF6BAC47309907DF6ull, e, (VBOOL)b0, (VBOOL)b1, (VBOOL)b2);
}
// natives.h:L1194
inline void SET_ENTITY_VISIBLE(Entity e, bool on) {
    call<void>(0x37B27ED0E86B4B03ull, e, (VBOOL)on);
}
// natives.h:L1130
inline void SET_ENTITY_ALPHA(Entity e, int alpha, bool skin) {
    call<void>(0xE2618458F20896D4ull, e, alpha, (VBOOL)skin);
}
// natives.h:L1170
inline void SET_ENTITY_LOD_DIST(Entity e, int dist) { call<void>(0x58378840A04BF80Full, e, dist); }
// natives.h:L1134
inline void SET_ENTITY_AS_MISSION_ENTITY(Entity e, bool s0, bool s1) {
    call<void>(0xF7D1A79123E63D77ull, e, (VBOOL)s0, (VBOOL)s1);
}
// natives.h:L974
inline void FREEZE_ENTITY_POSITION(Entity e, bool on) {
    call<void>(0x294E68AB82610485ull, e, (VBOOL)on);
}
// natives.h:L960 — 參數是「16-byte 實體參照的位址」，不是把兩 cell 拆開推進去。
// （GTA V 的 DELETE_ENTITY(Entity*) 慣例；標頭宣告成 1 個 Any 也支持這點）
inline void DELETE_ENTITY_PTR(Entity& e) {
    call<void>(0x42E65B68B32C7387ull, (Any)(uintptr_t)&e);
}
// natives.h:L1178 — 關掉「自己和某實體」的碰撞
inline void SET_ENTITY_NO_COLLISION_ENTITY(Entity a, Entity b, bool on) {
    call<void>(0x7DDC3C721FC840F9ull, a, b, (VBOOL)on);
}

// ---- 行人 -----------------------------------------------------------------
// natives.h:L3477 附近 — 同 DELETE_ENTITY，參數是實體參照的位址
inline void DELETE_PED_PTR(Entity& e) { call<void>(0x066C9A3A33F10EBFull, (Any)(uintptr_t)&e); }
// natives.h:L3681 — 關掉 AI 事件反應，避免遠端玩家 ped 自行逃跑/攻擊
inline void SET_BLOCKING_OF_NON_TEMPORARY_EVENTS(Entity e, bool on) {
    call<void>(0x9268240B607556B2ull, e, (VBOOL)on);
}
// natives.h:L3785
inline void SET_PED_MAX_HEALTH(Entity e, int hp) { call<void>(0xB0CBE62C0A09C873ull, e, hp); }
// natives.h:L3763
inline void SET_PED_DESIRED_HEADING(Entity e, float h) {
    call<void>(0xD557018F55A58131ull, e, h);
}
// natives.h:L3755
inline void SET_PED_CONFIG_FLAG(Entity e, int flag, bool on) {
    call<void>(0x40BE3B9CE6EC01B3ull, e, flag, (VBOOL)on);
}
// natives.h:L3775
inline void SET_PED_INTO_VEHICLE(Entity ped, Entity veh, int seat) {
    call<void>(0x61E3F9C208A4F29Dull, ped, veh, seat);
}
// natives.h:L3571
inline bool IS_PED_IN_ANY_VEHICLE(Entity e, bool a, bool b, bool c) {
    return call<VBOOL>(0xE2DA35F466854298ull, e, (VBOOL)a, (VBOOL)b, (VBOOL)c) != 0;
}
// natives.h:L3505
inline Entity GET_VEHICLE_PED_IS_USING(Entity e, bool b) {
    return call<Entity>(0xE5D157829F6B52FEull, e, (VBOOL)b);
}
// natives.h:L3779
inline void SET_PED_KEEP_TASK(Entity e, bool on) { call<void>(0xF043FD1068E2C789ull, e, (VBOOL)on); }

// ---- 任務 -----------------------------------------------------------------
// natives.h:L6460
inline void TASK_TURN_PED_TO_FACE_ENTITY(Entity ped, Entity target, int ms,
                                         float a, float b, float c) {
    call<void>(0xEEACAC53A52DC2BFull, ped, target, ms, a, b, c);
}

// ---- 載具 -----------------------------------------------------------------
// natives.h:L7364
inline bool SET_VEHICLE_ON_GROUND_PROPERLY(Entity v, bool a, int b, bool c) {
    return call<VBOOL>(0xFE1F80AD8D9CCCDAull, v, (VBOOL)a, b, (VBOOL)c) != 0;
}
// natives.h:L7284
inline void SET_VEHICLE_DOORS_LOCKED(Entity v, int state) {
    call<void>(0xF8A2AA2669087595ull, v, state);
}

// ---- 圖形 / 世界 ----------------------------------------------------------
// natives.h:L1684 — p1/p2 是輸出指標（screenX, screenY 的 float*）
// 同一位址空間，直接傳本行程區域變數位址即可。
inline bool GET_SCREEN_COORD_FROM_WORLD_COORD(Vector3 world, float* sx, float* sy) {
    return call<VBOOL>(0x3374F13934AF2850ull, world,
                       (Any)(uintptr_t)sx, (Any)(uintptr_t)sy) != 0;
}
// natives.h:L2474 — p1 = groundZ 輸出, p2 = normal 輸出（Vector3*，可傳 nullptr？不確定，故一律給緩衝）
inline bool GET_GROUND_Z_AND_NORMAL_FOR_3D_COORD(Vector3 pos, float* groundZ, Vector3* normal) {
    return call<VBOOL>(0x9CE61954D5D63565ull, pos,
                       (Any)(uintptr_t)groundZ, (Any)(uintptr_t)normal) != 0;
}

// ---- 武器 / 動作 / 載具（v1.1 同步用）-------------------------------------
// natives.h:L7981 — p1 是輸出指標（Hash*）
inline bool GET_CURRENT_PED_WEAPON(Entity ped, uint32_t* outHash, int p2, bool p3) {
    return call<VBOOL>(0x465FE2ABC5781BB4ull, ped, (Any)(uintptr_t)outHash, p2, (VBOOL)p3) != 0;
}
// natives.h:L8039 — 讓遠端替身「看起來」拿著同一把武器（純視覺，不做傷害同步）
inline void SET_CURRENT_PED_WEAPON(Entity ped, uint32_t hash) {
    call<void>(0xAB6883F352096D4Dull, ped, (Hash)hash, (VBOOL)1, 0, (VBOOL)0, (VBOOL)0, 0);
}
// natives.h:L6368 — 用導航走到座標：ped 會播走路/跑步動畫，取代「每幀硬設座標」的滑行
inline void TASK_GO_TO_COORD_ANY_MEANS(Entity ped, Vector3 pos, float speed, Entity vehicle,
                                       bool p4, Hash clipset, float p6) {
    call<void>(0x8705C177A43BB734ull, ped, pos, speed, vehicle, (VBOOL)p4, clipset, p6);
}
// natives.h:L6166
inline void CLEAR_PED_TASKS(Entity ped, bool b1, bool b2) {
    call<void>(0xE9500D321E10C3EDull, ped, (VBOOL)b1, (VBOOL)b2);
}
// natives.h:L3581
inline bool IS_PED_IN_VEHICLE(Entity ped, Entity veh, bool a, bool b, bool c) {
    return call<VBOOL>(0xD86446245C11B5F8ull, ped, veh, (VBOOL)a, (VBOOL)b, (VBOOL)c) != 0;
}

}  // namespace nv
