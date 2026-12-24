# Chess Park — Security Architecture & Controls

Chess Park is designed as a public-facing production service with defense-in-depth across authentication, transport, abuse prevention, database integrity, and privacy.

---

## 1. Authentication & Session Management

- **Instant Guest Identity:** On first visit (`GET /api/v1/me`), the server generates a cryptographically random 32-byte token (`OsRng`), assigns a random guest username, and stores only the **SHA-256 hash** of the token in SQLite (`sessions.token_hash`).
- **Cookie Security (`cp_session`):**
  - `HttpOnly`: Not accessible via JavaScript (`document.cookie`), preventing XSS token theft. `localStorage` is never used for authentication.
  - `SameSite=Lax`: Protects against cross-site form/fetch CSRF while allowing top-level navigation links (e.g. invite links).
  - `Secure`: Enabled by default in production (`COOKIE_SECURE=true` when `APP_ENV=production`) so cookies are only sent over HTTPS.
- **Sliding Expiry & Rotation:** Sessions have a 6-month (`SESSION_TTL_DAYS=180`) sliding expiry and rotate tokens periodically (every 24 hours) as well as on `claim` and `login` to prevent session fixation.

---

## 2. Password Hashing (Argon2id)

- Optional account claiming and login use **Argon2id** (`argon2` crate) with parameters tuned for a 2-core i5-7200U budget (~100–250 ms per hash):
  - `m_cost = 19456` (19 MiB)
  - `t_cost = 2`
  - `p_cost = 1`
- All hashing and verification runs inside `tokio::task::spawn_blocking` so the async event loop is never blocked.
- Concurrent Argon2id operations are bounded by a `tokio::sync::Semaphore(MAX_CONCURRENT_HASHES)` (default `2`) to prevent CPU/memory exhaustion under login floods.

---

## 3. CSRF & Cross-Site WebSocket Hijacking (CSWSH) Protection

- The `origin_check` middleware (`server/src/middleware/origin.rs`) validates the `Origin` header on:
  - Every state-changing REST request (`POST`, `PUT`, `PATCH`, `DELETE`)
  - Every WebSocket upgrade (`GET /ws`)
- Allowed origins are derived from `PUBLIC_HOSTNAME` (plus `http://localhost:8080` and `http://127.0.0.1:8080` when `APP_ENV=development`).
- Missing or mismatched `Origin` headers are rejected with `403 Forbidden` (`ORIGIN_MISMATCH`).

---

## 4. Real Client IP Behind Reverse Proxy / Tunnel

- Behind Cloudflare Tunnel (`cloudflared`), the TCP peer address seen by Axum is `127.0.0.1` / `::1`.
- `ClientIp` (`server/src/middleware/client_ip.rs`) reads `CF-Connecting-IP` **only** when both:
  1. The TCP peer address is loopback (`127.0.0.1` or `::1`), **and**
  2. `TRUST_PROXY_LOOPBACK=true`.
- Direct non-loopback connections never trust `CF-Connecting-IP`, preventing IP spoofing.

---

## 5. Rate Limits, Abuse Caps & Game Integrity

Configurable via `.env` (see `.env.example`):

| Control | Default | Purpose |
|---|---:|---|
| `RATE_LIMIT_RPS` | `20` | HTTP/WS per-connection/IP rate limit |
| WebSocket max frame | `16 KB` | Rejects oversized WS payloads |
| `MAX_WS_CONNECTIONS_TOTAL` | `200` | Global WS connection cap (`503` when full) |
| `MAX_WS_CONNECTIONS_PER_IP` | `10` | Per-IP WS connection cap (`503` when full) |
| `MAX_ACTIVE_GAMES_TOTAL` | `100` | Global active games cap |
| `MAX_ACTIVE_GAMES_PER_USER` | `2` | Prevents game-slot exhaustion per user |
| `MAX_OPEN_CHALLENGES_PER_USER` | `3` | Prevents lobby spam |
| `MAX_SPECTATORS_PER_GAME` | `50` | Bounds broadcast fan-out |
| `MAX_RATED_GAMES_SAME_PAIR_PER_DAY` | `5` | Prevents rating farming between two accounts |
| `MAX_RATED_GAMES_SAME_IP_PER_DAY` | `5` | Prevents self-boosting from the same IP |

- **Server-Authoritative Chess & Clocks:** All multiplayer moves are validated with `shakmaty`, sequence numbers prevent replay/stale moves, and server monotonic `Instant` clocks (with bounded `<= 150 ms` lag allowance) are authoritative.
- **Bot Game Validation:** `POST /api/v1/games/bot` enforces a 64 KB body cap, 500-ply cap, full `shakmaty` move replay validation, and `rated = 0`.

---

## 6. Database & System Hardening

- **SQLite Safety:** All queries use SQLx parameterized bindings (no string-interpolated SQL). Pool initialization enforces `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, and `PRAGMA synchronous = NORMAL`.
- **Backups:** Daily `sqlite3 .backup` snapshots with `PRAGMA integrity_check` verification, stored in `/var/lib/chess-park/backups`.
- **Systemd Sandboxing:** `chess-park.service` runs as unprivileged user `chess-park` with `NoNewPrivileges=true`, `ProtectSystem=strict`, `ProtectHome=true`, `PrivateTmp=true`, `ReadWritePaths=/var/lib/chess-park`, and `MemoryMax=1500M`.

---

## 7. Privacy

- **Zero-PII Design:** No email addresses, phone numbers, or real names are collected.
- **Abuse Signals Only:** IP addresses and User-Agent strings are recorded on accounts/sessions strictly for rate limiting and abuse prevention, never as authentication.
- **No Secret Leakage:** Passwords, password hashes, raw session tokens, internal filesystem paths, and private IPs are never returned in API responses or written to logs.
