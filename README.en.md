# GTA6Coop

**Unofficial private co-op for GTA VI on PC.** Runs the Xbox Series build of *Grand Theft Auto VI*
through the [LARP](https://github.com/larpcity/larp) compatibility layer on Windows, and lets you and
your friends see each other in the same world.

Press **F7** in game, pick a server, connect. That's it.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey.svg)](#requirements)
[![Node](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](#server)
[![Version](https://img.shields.io/badge/version-1.1.0-informational.svg)](CHANGELOG.md)

[繁體中文](README.md) · [Server deployment](deploy/README.md) · [Protocol](docs/PROTOCOL.md) · [Changelog](CHANGELOG.md)

---

## Project at a glance

GTA6Coop is an experimental private-coop package built around three connected pieces:

| Piece | Purpose |
|---|---|
| **In-game plugin** | Shows servers, connects players, syncs position and orientation, and renders remote players |
| **UDP relay server** | Passes live player state between clients and exposes a read-only local dashboard |
| **Dashboard** | Displays online players, map trails, network traffic, 60-second history, and join/leave events |

The implementation focuses on lightweight state relay rather than a hosted matchmaking platform:
players can run their own relay, manage a small private roster, and monitor activity from one browser window.

---

## What it is / what it is not

| It is | It is not |
|---|---|
| An in-game server browser (F7) that can join **anyone's** server | ❌ A way to connect to official GTA Online |
| Real-time player position/heading sync at 20 Hz | ❌ Mission, story or save-game sync |
| Remote players rendered as NPC stand-ins (`spawnPed`) | ❌ Authoritative simulation (relay runs no game physics) |
| **Walk/run animation, vehicles and held weapons** (v1.1) | ❌ Real anti-cheat (server-side sanity checks only) |\n| A one-command UDP relay server (Node.js, zero npm deps) | ❌ Encryption (planned) |
| A read-only web dashboard (who's online, where, latency, events) | ❌ A public server-list service (planned) |

> This project ships **no Rockstar game files, assets or keys**. You must own a copy of the game.
> Not affiliated with Rockstar Games or Take-Two Interactive.

---

## Features

### In-game server browser (F7)

![In-game server browser](docs/screenshot-browser.jpg)

- Every row shows **players / latency / password required**, queried with an `INFO_REQ` packet —
  the client **does not join**, and leaves no ghost player behind.
- `↑↓` or `W/S` to select, `Enter`/`F` to connect, `R` re-probe, `A` type an address, `H` help, `Esc` close.
- Green dot marks the server you are connected to; the selected row shows the server's self-reported
  name and uptime.
- Manually typed servers are written back to the list file.
- The last connected server is remembered across game restarts.

### In-game HUD (F5)

![HUD](docs/screenshot-hud.jpg)

Server name, address, player count, latency, and per-player distance/state.

### Server dashboard (browser)

![Server dashboard](docs/screenshot-panel.jpg)

```bash
node server/index.js --port 24888 --name "My server" --dashboard 8080
```

Live minimap with trails and a scale bar, 60-second history charts, packet rates, event log.
`tools/server-window.ps1` opens it as a standalone Edge/Chrome app window (closing the window stops the server).

---

### Character-library launcher

Double-click **`launcher\啟動啟動器.bat`** for a single window that manages:

- **Profiles** — each with its own nickname, server, sync options and a **save backup/restore** (~1.3 MB)
- **One-click launch** — applies the profile, then starts the game through LARP (Xbox Series X/S mode)
- **Server status** — players, latency, password flag (probing never joins the server)
- **Game log** tail

Restoring a save always snapshots the current one first. See [launcher/README.md](launcher/README.md).

---

## Requirements

- Windows 10/11 x64
- A working **LARP** (or another VIctory-family layer) setup that can already reach the in-game world
- Game build **Xbox Series v1.0.2.1** only
  (PE timestamp of `game_scarlett_master.exe` must be `0x6AF783D4`; the plugin refuses to run otherwise)
- Node.js 18+ for the relay server (local or cloud)

---

## Quick start

### A. I just want to play

1. Get `GTA6Coop-Client-*.zip` from your host (your server address is already baked in)
2. Extract → double-click **`安裝到LARP.bat`** (install into LARP)
3. Optional: **`檢查伺服器.bat`** to verify connectivity before launching
4. Launch the game via LARP, press **F7**, pick a server, `Enter`

### B. I want to host

```powershell
cd <repo>\server
node index.js --port 24888 --max-players 8 --password yourpassword --name "My server"
```

Point friends' `mods\GTA6Coop.ini` at your IP, or add your server to their `mods\GTA6Coop.servers`.

Cloud hosting (Ubuntu one-liner, systemd, firewall, dashboard over SSH tunnel) →
**[deploy/README.md](deploy/README.md)**.

### C. I want to build from source

```powershell
pwsh -ExecutionPolicy Bypass -File .\plugin\build\build.ps1 -Toolchain "C:\tools\mingw64"
pwsh -ExecutionPolicy Bypass -File .\scripts\install.ps1 -Server <host> -PlayerName "you"
```

Requires a portable **MinGW-w64** toolchain (x86_64, posix-seh, UCRT). Visual Studio is not needed.
Output: `dist\GTA6Coop.asi` — an x64 DLL that only depends on KERNEL32, WS2_32 and the system UCRT.

### D. Publish to GitHub

```powershell
cd <repo>
pwsh -ExecutionPolicy Bypass -File .\publish.ps1 -GitHubUser yourname
```

Runs safety checks first (no game files, no oversized blobs, no personal paths), then replaces the
`OWNER` placeholders, keeps the branch on `master`, sets the remote and — if the `gh` CLI is
authenticated — creates the repository and pushes. Options: `-DryRun`, `-SkipPush`,
`-Visibility public`, `-RepoName`.

---

## In-game keys

| Key | Action | Configurable in `GTA6Coop.ini` |
|---|---|---|
| **F7** | Server browser | `menu_key = F7` |
| **F5** | HUD | `hud_key = F5` |
| **F6** | Reconnect to current server | fixed |
| **F3** | Player name tags | fixed |
| F4 | ViceHook's own menu (third-party) | — |
| F9 | LARP's frame-rate panel (deliberately avoided) | — |

Inside the menu: `↑↓`/`W S`, `PgUp`/`PgDn`, `Home`/`End`, `Enter`/`F` connect, `R` re-probe,
`A` type an address, `H` help, `Esc` close.

> While the menu is open, gamepad navigation is blocked; the keyboard still reaches the game,
> so W/S browsing can move your character. Known trade-off — see [docs/SERVER_BROWSER.md](docs/SERVER_BROWSER.md).

---

## Server list file

`mods\GTA6Coop.servers`, one server per line:

```text
# name | host:port | password
Local        | 127.0.0.1:24888 |
Alice's      | 1.2.3.4:24888 |
Bob's        | play.example.com:24888 | hispassword
```

Edit, save, press **F7** then **R** in game — no restart needed.

---

## Architecture

```
Player A                     Relay server                    Player B
┌──────────────┐  UDP 24888  ┌──────────────┐  UDP 24888  ┌──────────────┐
│ game + plugin│ ──────────► │ server/index │ ◄────────── │ game + plugin│
│ GTA6Coop.asi │             │  (Node.js)   │             │ GTA6Coop.asi │
└──────────────┘             └──────┬───────┘             └──────────────┘
                                    │ HTTP/SSE (read-only)
                                    ▼
                            web dashboard
```

- **Client**: a C++ `.asi` plugin loaded by [ViceHook](https://github.com/0x000null/vicehook).
  It reads local player state through game natives, spawns NPC stand-ins with `spawnPed()` and
  writes their coordinates/heading every frame.
- **Server**: pure Node.js UDP relay. **No authoritative simulation** — it only relays positions
  and applies basic sanity checks.
- **Protocol**: G6CP v1 — see [docs/PROTOCOL.md](docs/PROTOCOL.md) (includes test vectors).

---

## Repository layout

```
GTA6Coop/
├─ plugin/           C++ .asi client (src/ + build/build.ps1)
├─ server/           UDP relay + dashboard + self-test (Node.js)
├─ launcher/         character-library launcher (Node + web UI)
├─ deploy/           cloud deployment: systemd / Docker / client-pack sources
├─ scripts/          install.ps1, pack-client.ps1
├─ tools/            server-window.ps1, check-server.ps1, sim-players.js, verify-wire.js
├─ docs/             protocol, native map, dashboard, server browser, screenshots
├─ vendor/vicehook/  ViceHook 0.3.2 (MIT, with SDK headers)
├─ LICENSE           MIT
└─ NOTICE.md         third-party components and licenses
```

---

## Testing

```bash
# relay server: 27 checks (protocol vectors, relay, timeout, rate limit, bad packets, rotation)
cd server && npm test

# client decoder vs real server: 16 bit-exact checks
node tools/verify-wire.js --port 24899

# see the dashboard without players
node server/index.js --port 24888 --dashboard 8080
node tools/sim-players.js --port 24888 --count 5 --seconds 300
```

---

## Verified / known limitations

Verified on real hardware (RTX 4060 Ti, LARP v1.2.6-rc.1, game v1.0.2.1): plugin load and script
registration, handshake, reading real coordinates/health/64-bit model key, HUD rendering, remote
stand-in spawning (0.94 m error, correct heading conversion), peer cleanup on disconnect, F7 menu
open/probe/navigate, relay server 27/27 self-test, bit-exact protocol alignment 16/16, dashboard live updates.

Limitations:

- Vehicle collision/damage is not synced; weapons are visual only (no damage sync)
- No authoritative simulation; a malicious client can report bogus positions
- Plaintext UDP; `--password` is only a "fat finger" guard → use WireGuard/Tailscale for privacy
- Recommended ≤ 17 players; no persistence, no ban/kick
- Connecting by pressing `Enter` from the in-game list could not be verified automatically on the
  test machine due to synthetic-input limitations — please confirm manually

---

## License & credits

- This project: **MIT** (see [LICENSE](LICENSE))
- **[ViceHook](https://github.com/0x000null/vicehook)** — MIT, © 2026 Ethan Aldrich: script hook and
  `.asi` loader this project builds on (vendored in `vendor/`)
- **[LarpCity / VIctory](https://github.com/larpcity/larp)** — GPL-3.0: Xbox→Windows compatibility
  layer (**not** vendored; runtime dependency only)
- **ScriptHook VI / NativeDB** — CC BY 4.0: source of the `natives.h` data
- Full third-party notices: [NOTICE.md](NOTICE.md)

## Disclaimer

For personal research and private sessions between friends only. This project **cannot** connect to
any official Rockstar online service and contains no game files, assets or keys. You must own a copy
of the game and accept all risk. GTA, Grand Theft Auto and Rockstar Games are trademarks of
Take-Two Interactive.
