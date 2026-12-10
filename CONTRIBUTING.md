# Contributing

Thanks for helping. This project is small and deliberately dependency-free — please keep it that way.

## Ground rules

- **Never commit game files.** No `.rpf`, `.exe`, `.dvd`, `.xvd`, `.ttpf`, saves, or anything extracted
  from the game. The repository must stay usable without a game copy.
- Keep the relay server **npm-free** (Node built-ins only). CI checks that.
- Keep the client plugin dependency-free except ViceHook (vendored).
- Do not add anything that connects to Rockstar's online services, or that automates cheating in
  multiplayer. This project is for private sessions only.
- Be honest in docs: if something is not implemented, say so.

## Repository layout

| Path | What |
|---|---|
| `plugin/src/` | C++ client (`.asi`): `coop.cpp`, `menu.h`, `serverlist.h`, `net.h`, `config.h`, `natives_ext.h`, `vh_api.h` |
| `plugin/build/build.ps1` | Build script (MinGW) |
| `server/` | Node.js relay: `index.js`, `lib/protocol.js`, `lib/dashboard.js`, `public/index.html`, `test/selftest.js` |
| `deploy/` | systemd/Docker/cloud install + client-pack sources |
| `scripts/`, `tools/` | PowerShell helpers (install, pack, window, connectivity check) and Node diagnostics |
| `docs/` | Protocol, native map, dashboard, server browser |

## Prerequisites

- **Plugin:** portable MinGW-w64 (x86_64, posix-seh, UCRT). Visual Studio is not required.
  On MSYS2: `pacman -S mingw-w64-ucrt-x86_64-gcc` (path `C:\msys64\ucrt64`).
- **Server/tools:** Node.js 18+ (CI runs 18, 20 and 22).

## Build & test

```powershell
# client plugin -> dist/GTA6Coop.asi
pwsh -ExecutionPolicy Bypass -File ./plugin/build/build.ps1 -Toolchain "C:\msys64\ucrt64"

# relay server self-test (27 checks)
cd server; npm test

# client-decoder vs real-server, bit-exact (18 checks)
node server/index.js --bind 127.0.0.1 --port 24899 --quiet &
node tools/verify-wire.js --port 24899

# dashboard without players
node server/index.js --port 24888 --dashboard 8080
node tools/sim-players.js --port 24888 --count 5 --seconds 120
```

CI (`.github/workflows/ci.yml`) runs: JS syntax checks, server self-test, wire test, dashboard smoke
test, MinGW build + PE x64 verification, PowerShell/shell syntax, and Markdown link checking.

## Code style

- C++20, no exceptions crossing module boundaries, no allocations in the per-frame path where avoidable.
- All game-native calls go through `natives_ext.h` (keep the `natives.h:LNNNN` line references).
- Anything that can throw must be wrapped at the entry points (`scriptMain`, `OnKey`, `DllMain`).
- Protocol changes: update `docs/PROTOCOL.md` **and** `server/lib/protocol.js` **and** the C++ decoder
  in the same PR. Add or extend a test vector.
- When you cite `docs/PROTOCOL.md` from another doc, reference the **section number** (§2.4, §5), never
  a line number — lines drift on every edit and `docs/NATIVE_MAP.md` carried a dozen dead line citations
  that way.
- Test counts are quoted in the READMEs, `CHANGELOG.md`, `CONTRIBUTING.md` and the CI step names.
  If you add or remove a check in `server/test/selftest.js` or `tools/verify-wire.js`, update all of them.
- Keep user-facing strings in Traditional Chinese in `README.md`/docs and English in `README.en.md`.
  Use 協定 (not 協議) for the wire protocol, and 插件 for the client plugin.

## Pull requests

1. Keep PRs focused; one concern per PR.
2. Describe **what you tested and how** (hardware, game build PE timestamp, LARP version).
3. If you changed the menu/HUD, include a screenshot.
4. If behaviour is unverified on real hardware, say so explicitly in the PR body.
5. CI must be green.

## Reporting bugs

Please include:

- `mods\GTA6Coop.log`, `mods\ViceHook.log` and `Desktop\larp\logs\play.log` tails
- Game build (PE timestamp of `game_scarlett_master.exe`; expected `0x6AF783D4` for v1.0.2.1)
- LARP version (see `Desktop\larp\BUILD.txt`)
- GPU / driver / Windows version
- Whether `worldsmith.dll` or `ViceMenu.asi` is also present in `mods\`
- Exact steps to reproduce

## License

By contributing you agree that your contributions are licensed under the project's MIT license
(see [LICENSE](LICENSE)).
