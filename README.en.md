# GTA6Coop

Unofficial private co-op for GTA VI on PC. It runs the Xbox Series build of *Grand Theft Auto VI*
through the [LARP](https://github.com/larpcity/larp) compatibility layer on Windows, and lets players
connected to the same server see each other's characters.

Press **F7** in game, pick a server, connect. That is all you need to remember: install the plugin,
know the server address. (With the [launcher](launcher/README.md) you do not even need the address —
it searches your network and lists what answers.)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey.svg)](#requirements)
[![Node](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](#server-and-dashboard)
[![Version](https://img.shields.io/badge/version-1.2.0-informational.svg)](CHANGELOG.md)

[繁體中文](README.md) · [Server deployment](deploy/README.md) · [Protocol](docs/PROTOCOL.md) · [Changelog](CHANGELOG.md)

---

## Three parts

| Part | What it does |
|---|---|
| In-game plugin (C++ `.asi`) | Server list, connection, position/heading sync, remote player stand-ins |
| UDP relay server (Node.js) | Forwards live player state between clients; no authoritative simulation |
| Web dashboard | Players online, movement trails, packet rates, 60-second history, join/leave events |

---

## What it does / what it does not

| It does | It does not |
|---|---|
| In-game server browser (F7) that can join anyone's server | Connect to official GTA Online |
| Real-time position/heading sync, 20 Hz by default | Sync missions, story or save games |
| Walk/run animation sync (v1.1 — remote players no longer glide) | Authoritative simulation; the relay runs no game physics |
| Remote players driving vehicles (v1.1 — spawns the matching vehicle and seats the stand-in) | Anti-cheat; there are only server-side sanity checks |
| Held-weapon appearance sync (v1.1 — visual only, no damage) | Encryption |
| A UDP relay server started with one command (Node.js, zero npm dependencies) | A public server-list service |
| A read-only web dashboard: who is online, where, latency, events | |

> This project ships **no Rockstar game files, assets or keys**. You must own a copy of the game.
> Not affiliated with Rockstar Games or Take-Two Interactive, and not endorsed by them.

---

## Requirements

- Windows 10/11 x64
- A working **LARP** (or another VIctory-family layer) setup that already reaches the in-game world
- Game build **Xbox Series v1.0.2.1** and nothing else
  (PE timestamp of `game_scarlett_master.exe` must be `0x6AF783D4`; the plugin refuses to load otherwise)
- Node.js 18+ for the relay server, local or cloud

---

## Getting started

### A. Use the launcher (least fuss)

1. Unpack the `GTA6Coop-Client-*.zip` your host gave you
2. Double-click **`launcher\啟動啟動器.bat`** → press **搜索局域网** (or type the address your friend
   gave you) → click the row → press **玩** ("Play"). The first Play creates a profile for you

### B. Install by hand and join someone else's server

1. Get the `GTA6Coop-Client-*.zip` from your host — the server address is already in it
2. Extract, then double-click **`安裝到LARP.bat`**
3. Double-click **`檢查伺服器.bat`** to confirm connectivity — no need to start the game
4. Launch the game via LARP, press **F7**, pick a server, `Enter`

### C. Host your own server

```powershell
cd <repo>\server
node index.js --port 24888 --max-players 8 --password yourpassword --name "My server"
```

Point friends' `mods\GTA6Coop.ini` at your IP, or add your server to their `mods\GTA6Coop.servers`.
For cloud hosting (Ubuntu one-liner, systemd, firewall rules, dashboard over an SSH tunnel), see
**[deploy/README.md](deploy/README.md)**.

### D. Build from source

```powershell
pwsh -ExecutionPolicy Bypass -File .\plugin\build\build.ps1 -Toolchain "C:\tools\mingw64"
pwsh -ExecutionPolicy Bypass -File .\scripts\install.ps1 -Server <host> -PlayerName "you"
```

Requires a portable **MinGW-w64** toolchain (x86_64, posix-seh, UCRT). Visual Studio is not needed.
Output: `dist\GTA6Coop.asi`, an x64 DLL depending only on KERNEL32, WS2_32 and the system UCRT.

### E. Publish to GitHub

```powershell
cd <repo>
pwsh -ExecutionPolicy Bypass -File .\publish.ps1 -GitHubUser yourname
```

It runs safety checks first (no game files, no oversized blobs, no personal paths in version control)
and only proceeds if all of them pass: it replaces the `OWNER` placeholders in the docs, keeps the
branch on `master`, sets the remote, and creates and pushes the repository when the `gh` CLI is
authenticated. Options: `-DryRun`, `-SkipPush`, `-Visibility public`, `-RepoName`.

---

## In game

### Server browser (F7)

![In-game server browser](docs/screenshot-browser.jpg)

Each row shows player count, latency and whether a password is required. Those numbers come from an
`INFO_REQ` query packet: querying does not join the server and leaves no ghost player behind.

- `↑↓` or `W S` to select, `Enter`/`F` to connect, `R` to re-probe, `A` to type an address, `H` for help, `Esc` to close
- `PgUp`/`PgDn` to page, `Home`/`End` to jump to the first and last row
- A green dot marks the server you are connected to; the selected row shows the server's self-reported
  name and uptime
- Addresses you type manually are written back to the list file and survive restarts
- The last connected server is remembered, so the game reconnects on next launch

### Status panel (F5)

![HUD](docs/screenshot-hud.jpg)

Server name and address, player count, latency, and each player's distance and state.

### Keys

| Key | Action | Configurable in `GTA6Coop.ini` |
|---|---|---|
| **F7** | Server browser | `menu_key = F7` |
| **F5** | Status panel (HUD) | `hud_key = F5` |
| **F6** | Reconnect to current server | fixed |
| **F3** | Player name tags | fixed |
| F4 | ViceHook's own menu (third-party) | — |
| F9 | LARP's frame-rate panel (deliberately avoided) | — |

Inside the menu: `↑↓`/`W S` select, `PgUp`/`PgDn` page, `Home`/`End` jump, `Enter`/`F` connect,
`R` re-probe, `A` type an address, `H` help, `Esc` close.

> While the menu is open, gamepad navigation is blocked but the keyboard still reaches the game, so
> browsing with `W`/`S` can move your character. Known trade-off — see
> [docs/SERVER_BROWSER.md](docs/SERVER_BROWSER.md).

### Server list file

`mods\GTA6Coop.servers`, one server per line, formatted `name | host:port | password`:

```text
# comments start with # or ;
Local        | 127.0.0.1:24888 |
Alice's      | 1.2.3.4:24888 |
Bob's        | play.example.com:24888 | hispassword
```

Name and password may both be left empty. Save, then press **F7** and **R** in game — no restart needed.

---

## Launcher (server lobby + character library)

For people who would rather not edit an ini. Double-click **`launcher\啟動啟動器.bat`** for one window
that handles:

- **Server lobby** — press **搜索局域网** ("search the LAN") once and every server that answers on your
  segment is listed. The host never has to announce an address and the player never has to know one.
  You can also type an address directly; filter by name or address, walk the list with ↑↓, press Enter
- **One row per server** — a relay that answers on several network cards (VPN + LAN) is collapsed into
  one row, and the other addresses become **route chips**: if the fastest one times out, click a chip to
  switch without rescanning
- **Probing before Play** — a password-protected server asks for the password, an unreachable one asks
  whether to launch anyway (reconnect with F7 in game), a missing plugin says so. Every outcome has a
  next step instead of a dead toast
- **Profiles** — each with its own nickname, server and sync options, plus a **save backup and restore**
  (~1.3 MB per profile)
- **One-click launch** — applies the profile, then starts the game through LARP in Xbox Series X/S mode
- **Game log** tail — the end of `play.log`, so a failed launch does not mean hunting through folders

Discovery uses the existing session-free `INFO_REQ`, so it never joins a server or leaves a ghost player
behind. Restoring a save always snapshots the current one first, so a mis-click is recoverable. See
[launcher/README.md](launcher/README.md) for the features and the HTTP API.

---

## Server and dashboard

```bash
node server/index.js --port 24888 --name "My server" --dashboard 8080
```

The relay uses only Node.js built-ins — **no `npm install`**. Adding `--dashboard <port>` starts a
read-only web dashboard, bound to `127.0.0.1` by default:

![Server dashboard](docs/screenshot-panel.jpg)

Minimap with trails and a scale bar, 60-second history charts, packet rates, event log.
`tools\server-window.ps1` opens it as a standalone Edge/Chrome app window; closing the window stops
the server.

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

- **Client**: a C++ `.asi` plugin loaded by [ViceHook](https://github.com/0x000null/vicehook). It reads
  local player state through game natives, spawns NPC stand-ins with `spawnPed()` and writes their
  coordinates and heading every frame.
- **Server**: a UDP relay in plain Node.js. It forwards positions and applies basic sanity checks;
  there is **no authoritative simulation**.
- **Protocol**: G6CP v2 — see [docs/PROTOCOL.md](docs/PROTOCOL.md), which includes test vectors.

---

## Repository layout

```
GTA6Coop/
├─ plugin/           C++ client (.asi): src/ + build/build.ps1
├─ server/           UDP relay + dashboard + self-test (Node.js)
├─ launcher/         server lobby + character library (Node + web UI)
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
# relay server self-test: protocol vectors, relay, timeout, rate limit, bad packets, rotation
cd server && npm test          # or: node test/selftest.js

# client decoder vs a real server, bit-exact (start a test server first)
node server/index.js --port 24899 --quiet &
node tools/verify-wire.js --port 24899

# dashboard without real players: simulate 5 of them walking around
node server/index.js --port 24888 --dashboard 8080
node tools/sim-players.js --port 24888 --count 5 --seconds 300
```

---

## Tested status and limitations

> **v1.1 is a breaking protocol upgrade (G6CP v1 → v2)**: `STATE` 34 → 46 bytes, `PEER` 47 → 51 bytes.
> Client and server must be updated together; older builds get `REJECT(2)`.

Verified on real hardware (RTX 4060 Ti, LARP v1.2.6-rc.1, game v1.0.2.1):

- Plugin load, script registration, handshake with the server
- Reading real coordinates, health and the 64-bit model key; HUD rendering
- Remote stand-in spawning (0.94 m position error, heading conversion correct)
- Peer cleanup on disconnect, reconnect state machine
- F7 menu open and probe (player count, latency, dead servers shown as "no response"), arrow-key selection
- Relay self-test 27/27, bit-exact protocol alignment 18/18, dashboard updating live

Not yet verified, and known limitations:

- The v1.1 animation, vehicle and weapon sync has **not been seen in game yet**
- Vehicle collisions and damage are not synced; weapons are visual only, with no damage
- The relay is not authoritative — a malicious client can report bogus positions, though it cannot
  touch your save game
- Plaintext UDP; `--password` is a fat-finger guard, not a security control → use WireGuard or
  Tailscale to reach the internet
- Recommended ≤ 17 players; no persistence, no ban or kick
- Switching servers by pressing `Enter` in the in-game list could not be verified automatically on the
  test machine because of synthetic-input limitations — please confirm it manually

---

## License & credits

- This project: **MIT**, see [LICENSE](LICENSE)
- **[ViceHook](https://github.com/0x000null/vicehook)** — MIT, © 2026 Ethan Aldrich: the script hook and
  `.asi` loader this project builds on, vendored in `vendor/`
- **[LarpCity / VIctory](https://github.com/larpcity/larp)** — GPL-3.0: the Xbox→Windows compatibility
  layer. **Not** vendored; a runtime dependency only
- **ScriptHook VI / NativeDB** — CC BY 4.0: source of the `natives.h` data
- Full third-party notices: [NOTICE.md](NOTICE.md)

## Disclaimer

For personal research and private sessions between friends only. This project **cannot** connect to any
official Rockstar online service, and contains no game files, assets or keys. You must own a copy of the
game and accept all risk. GTA, Grand Theft Auto and Rockstar Games are trademarks of Take-Two Interactive.
