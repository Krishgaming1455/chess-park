# Chess Park

A self-hosted, always-online multiplayer chess community built around **zero-friction guest access**. Visitors open the URL, immediately receive a persistent guest identity (no registration or email required), and can play rated/unrated multiplayer games, challenge Stockfish bots, practice openings, and review completed games.

---

## Quick Local Start

1. **Configure environment:**
   ```bash
   cp .env.example .env
   ```
2. **Build frontend & release binary** (without `sudo`, Node 22+):
   ```bash
   ./deploy/build.sh
   ```
3. **Run the Rust server:**
   ```bash
   ./server/target/release/chess-park-server
   ```
4. Open **http://127.0.0.1:8080** in your browser.

For frontend hot-reload during development, run `npm run dev` in `web/` (Vite proxies `/api` and `/ws` to `http://127.0.0.1:8080`).

---

## Architecture Summary

- **Single Rust Binary (`server/`):** Axum HTTP + WebSocket server, Tokio async runtime, SQLite (`sqlx`, WAL mode, embedded migrations), `shakmaty` move/PGN validation, server-authoritative monotonic clocks, Argon2id (`spawn_blocking` + semaphore), and static serving of `web/dist` with SPA fallback.
- **React + TypeScript Frontend (`web/`):** Vite, Tailwind CSS, Chessground, dark theme by default (plus light theme toggle), mobile-friendly responsive layout, WebSocket client with auto-reconnection, and Web Audio API sound synthesis.
- **Client-Side Stockfish WASM (`web/public/engine/`):** Runs exclusively in browser Web Workers (`stockfish-19-lite-single.wasm`, ~1.8 MB) for 8 bot levels (configurable in `web/src/chess/botLevels.ts`) and local Game Review. **Zero server-side engine CPU usage.**
  - **Stockfish WASM Choice:** We use the **single-threaded** `lite-single` build instead of the multi-threaded `SharedArrayBuffer` build so the server does not need `Cross-Origin-Opener-Policy: same-origin` / `Cross-Origin-Embedder-Policy: require-corp` headers, ensuring compatibility across mobile Safari, Chrome, and Discord's in-app browser.

---

## Technical Decisions & Formulas

### ChessKit Licensing Decision
Chess Park's Game Review feature (evaluation bar, evaluation graph, move classification, and accuracy estimates) is a **clean-room re-implementation** of the review concepts inspired by ChessKit (`https://chesskit.org/`). No ChessKit GPL code or assets were copied into this repository. See [docs/THIRD_PARTY.md](docs/THIRD_PARTY.md) for details on Chess Park's own GPL-3.0 obligations from `shakmaty`, `chessground`, and `stockfish`.

### Elo Rating Calculation
Implemented in `server/src/rating/mod.rs` behind a `RatingCalculator` trait (so Glicko-2 can replace it later):
- Separate ratings per category (`bullet`, `blitz`, `rapid`; `unlimited` and bot games are unrated).
- Expected score: `E_a = 1 / (1 + 10^((R_b - R_a) / 400))`
- K-factor: `32` for provisional players (`games_played < 30`), `20` for established players (`>= 30`), minimum rating `100`.
- Rating integrity: games aborted with `< 2` plies are always unrated, and daily rated games between the same pair or same IP are capped (`MAX_RATED_GAMES_SAME_PAIR_PER_DAY`, `MAX_RATED_GAMES_SAME_IP_PER_DAY`).

### Game Review Accuracy Formula
Implemented in `web/src/chess/reviewEngine.ts`:
- Converts centipawn/mate evaluations to White win probability (`cpToWinProbWhite` logistic curve).
- Computes per-move expected-points loss and maps it to `[0, 100]` via `103.17 * exp(-4.354 * loss) - 3.17` (clamped).
- This is an independent open approximation and **does not** replicate Chess.com's proprietary CAPS/accuracy formula.

---

## Documentation

- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — Production Ubuntu deployment (`deploy/install.sh`), systemd, Cloudflare Named Tunnel, Tailscale Funnel, backups, PC uptime, and troubleshooting
- [docs/SECURITY.md](docs/SECURITY.md) — Sessions, Argon2id tuning, Origin checks, `CF-Connecting-IP` trust, rate limits, and privacy
- [docs/THIRD_PARTY.md](docs/THIRD_PARTY.md) — Third-party assets, versions, and GPL-3.0 licensing impact
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — System architecture
- [docs/CONTRACTS.md](docs/CONTRACTS.md) — Frozen DB schema, REST API, and WebSocket protocol (v1.1)
- [docs/PROJECT_BRIEF.md](docs/PROJECT_BRIEF.md) — Original project specification
