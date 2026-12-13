# Security Policy

## Supported versions

| Version | Supported |
|---|---|
| 1.1.x | ✅ |
| 1.0.x | ⚠️ security fixes only — 協定已是 v2，1.0.x 客戶端連不上 1.1 伺服器 |
| < 1.0 | ❌ |

## Reporting a vulnerability

**Please do not open a public issue.** Use GitHub's *"Report a vulnerability"* (Security → Advisories)
on this repository, or contact the maintainer privately through the address in the repository profile.

Include: affected component (client plugin / relay server / dashboard), steps to reproduce, and the
impact you believe it has. We will acknowledge within a few days.

## Threat model — please read before exposing a server

This project is designed for **private sessions between friends**, not for exposure to the internet.
Be aware of the following by design:

1. **The game protocol is plaintext UDP.** Anyone who can observe the traffic can read player
   positions, names and the (hashed) password. There is **no encryption and no authentication**.
2. **`--password` is not a security control.** It is compared as an `fnv1a32` hash purely to avoid
   accidental joins. It can be captured and replayed trivially.
3. **The relay is not authoritative.** It does basic sanity checks on coordinates and rate limits
   each source, but a malicious client can still report arbitrary positions for itself. It cannot
   corrupt other players' game state beyond what position data implies.
4. **The web dashboard is plain HTTP.** If you bind it to anything other than `127.0.0.1`:
   - set `--dashboard-token` (still sent in plaintext), and
   - put it behind a VPN or SSH tunnel. The recommended setup is
     `--dashboard-bind 127.0.0.1` + `ssh -L 8080:127.0.0.1:8080 user@host`.
5. **The server stores nothing.** No accounts, no passwords on disk, no logs persisted by default
   (stdout/journal only), no telemetry, no analytics. Restarting clears all player state.
6. **The client plugin runs inside the game process** with full access to it. Only install builds you
   trust; the official artifacts are the ones attached to GitHub Releases, and the build is
   reproducible from source with `plugin/build/build.ps1`.

## Recommended hardening

- Run the relay with `--bind 0.0.0.0` only if you actually need internet players; otherwise bind
  `127.0.0.1` and use a VPN.
- Prefer **Tailscale / WireGuard** over opening UDP 24888 to the world; this removes items 1, 2 and 4
  from the threat model entirely.
- Run the service as an unprivileged user (the provided systemd unit does this).
- Keep Node.js and the OS patched; the relay has no npm dependencies to audit.

## Scope

Out of scope: anything requiring a Rockstar online service, game-file reverse engineering results,
or issues that only manifest with pirated/patched builds other than the supported one
(Xbox Series v1.0.2.1, PE timestamp `0x6AF783D4`).
