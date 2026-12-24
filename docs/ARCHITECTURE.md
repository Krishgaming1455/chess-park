# Chess Park — Architecture

## 1. System Overview

Chess Park is a self-hosted, single-binary multiplayer chess platform running on Ubuntu Linux, exposed via a single permanent domain through Cloudflare Tunnel.

```
Browser (React + Vite + Tailwind + Chessground + Stockfish WASM Worker)
   │  HTTPS / WSS
   ▼
Cloudflare Edge ──▶ cloudflared (local daemon on Ubuntu)
                       │  HTTP/1.1 + WS on 127.0.0.1:8080
                       ▼
                 chess-park-server (single Rust/Axum binary)
                       ├── Static assets (web/dist)
                       ├── REST API (/api/v1/*)
                       ├── WebSocket Gateway (/ws)
                       ├── Auth & Guest Session Manager
                       ├── In-Memory Game & Clock Manager (Shakmaty)
                       ├── Lobby & Challenge Registry
                       ├── Rating Engine (Elo behind RatingCalculator trait)
                       └── SQLite (WAL mode, /var/lib/chess-park/chess-park.db)
```

## 2. Environment Inspection (Phase 0)

- **OS:** Ubuntu 22.04.5 LTS (`jammy`), x86_64 (`5.15.0-208-generic`)
- **Rust:** `rustc 1.100.0`, `cargo 1.100.0` (installed)
- **Build tools:** `gcc`, `build-essential`, `pkg-config`, `git 2.34.1` (installed)
- **Node.js / npm:** **Not installed** in current environment — must be installed (Node 20+ LTS) before building `web/` in Phase 1.
- **SQLite:** `libsqlite3-0` (3.37.2) runtime present; `sqlite3` CLI and `libsqlite3-dev` not installed. `sqlx` will use its bundled SQLite (`libsqlite3-sys`) so compilation does not depend on `libsqlite3-dev`. For Phase 7 backups, either `sqlite3` CLI will be installed or a Rust `VACUUM INTO` subcommand will be provided.
- **Cloudflared:** Not installed yet (Phase 7).

## 3. Key Architectural Decisions

### 3.1 Single Rust Binary, Zero Microservices
- `chess-park-server` serves both the API/WebSocket endpoints and the pre-built Vite static bundle (`web/dist`) with SPA fallback (`index.html`).
- All authoritative chess rules, move validation, clocks, draw detection, and rating calculations run in-process in Rust using `shakmaty`.

### 3.2 Zero-Friction Guest Identity
- First HTTP request (`GET /api/v1/me` or middleware on `/api/v1/*`) without a valid session cookie automatically creates a guest user (`SwiftKnight42` style) and sets an `HttpOnly`, `SameSite=Lax`, `Secure` (when HTTPS/production) session cookie.
- Raw tokens (256-bit CSPRNG) are never stored in SQLite; only their SHA-256 hex digest (`token_hash`) is persisted.
- Optional account claiming upgrades the existing guest row in-place (`is_claimed = 1`, optional Argon2id `password_hash`), preserving rating, history, and preferences.

### 3.3 Real Client IP Behind Cloudflare Tunnel
- Because `cloudflared` connects over `127.0.0.1`, Axum's peer IP is loopback.
- `ClientIp` extractor reads `CF-Connecting-IP` **only** when the TCP peer IP is loopback (`127.0.0.1` / `::1`) and `TRUST_PROXY_LOOPBACK=true`. Direct non-loopback connections ignore `CF-Connecting-IP` to prevent header spoofing.

### 3.4 Stockfish WASM & COOP/COEP Choice (Section 16)
- **Decision: Single-threaded Stockfish WASM in a Web Worker** (`stockfish-nnue-16-single` / single-threaded build).
- **Why:** Multi-threaded Stockfish WASM requires `SharedArrayBuffer`, which mandates `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. Those headers frequently break in-app browsers (Discord mobile webview, older iOS Safari) and third-party asset loading. Single-threaded WASM runs reliably across desktop Chrome/Firefox/Safari, mobile Safari, and Discord's in-app browser with low memory/CPU footprint on personal hardware.
- **Server policy:** The Rust server **never** runs Stockfish.

### 3.5 Server-Authoritative Clocks & Reconnection
- Each active game runs an authoritative server state in `DashMap` / `RwLock` + Tokio task/timer for timeout checking.
- Every move updates remaining milliseconds using `tokio::time::Instant` monotonic deltas, adds increment, and broadcasts the authoritative `whiteMs` and `blackMs` with a monotonic `seq` number.
- Disconnected players have a configurable grace period (default 45s; unlimited games do not timeout on disconnect) before abandonment, allowing seamless refresh/reconnect via their `HttpOnly` session cookie.

### 3.6 Rating Architecture
- `RatingCalculator` trait abstracts rating updates so Elo (K-factor 32 provisional < 30 games, 20 standard) is used in v1 and can be swapped for Glicko-2 without touching game or database logic.
- Separate ratings per category: `bullet` (1+0), `blitz` (3+0, 5+0), `rapid` (10+0, 15+10). `unlimited` games are unrated.

### 3.7 Licensing Strategy
- `chessground` (GPL-3.0) and `stockfish.wasm` (GPL-3.0) are GPL-licensed.
- The frontend (`web/`) and overall distribution compliance (including ChessKit-inspired review re-implementation vs reuse) will be documented in `docs/THIRD_PARTY.md` and `README.md`. Game review logic will be cleanly implemented in `web/src/chess/` using `chess.js` / `shakmaty`-compatible FEN/SAN helpers and Stockfish WASM without copying ChessKit GPL code unless explicitly attributed and GPL-compliant.
