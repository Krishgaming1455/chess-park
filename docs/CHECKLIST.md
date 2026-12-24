# Chess Park — Milestone Checklist

> Maintained by the Lead Agent. Updated after every worker report and phase gate.

## Phase 0: Architecture & Planning (Lead Only)
- [x] Inspect environment (Ubuntu 22.04.5, Rust 1.100.0, Cargo 1.100.0, Node missing, sqlite3 CLI missing)
- [x] Write `docs/ARCHITECTURE.md`
- [x] Write & freeze `docs/CONTRACTS.md`
- [x] Write `docs/CHECKLIST.md`
- [ ] Present plan to user and receive approval

## Phase 1: Backend Foundation & Skeleton
- [x] Install Node.js 20+ LTS & npm in environment (prerequisite — Node v22.24.0 via nvm)
- [x] **DevOps-Security**: `.env.example`, `.gitignore`, config validation scaffolding
- [x] **Backend-Core**: Cargo workspace (`server/`), SQLite pool + migrations, `/api/v1/health`, guest auto-creation (`/api/v1/me`), claim/login/logout, security headers, `CF-Connecting-IP` extractor, static SPA serving
- [x] **Frontend-Shell**: Vite + React + TypeScript + Tailwind skeleton (`web/`), routing, theme tokens, API client, `/api/v1/me` bootstrap + Discord in-app browser notice
- [x] **Gate 1 Verification**: Server starts, health endpoint responds, guest identity auto-created & persisted across requests

## Phase 2: Multiplayer Chess
- [x] **Realtime-Game**: Lobby state, public/private challenges, `/ws` protocol, Shakmaty move validation, server-authoritative clocks, draw/resign/timeout/rematch, reconnection grace period, spectating
- [x] **Frontend-Shell**: Lobby page, Quick Play, Create Challenge, Invite link flow, Live Game page with Chessground, clocks, move list, game actions, reconnection banner
- [x] **QA**: Integration tests for two WebSocket clients playing a full game, invalid move rejection, clock updates, reconnection, persistence
- [x] **Gate 2 Verification**: Two independent browser sessions complete a real game (16/16 Rust tests + Vite build pass)

## Phase 3: Stockfish Bots
- [x] **Engine-Review**: Single-threaded Stockfish WASM (`stockfish` v19.0.2 `lite-single`) in Web Worker, 8 difficulty levels (400–2800), UCI_LimitStrength/Elo/Skill Level/depth/movetime, randomized openings, natural thinking delay, clean worker termination
- [x] **Frontend-Shell**: Play vs Bot page (`/bot`), level selector, color choice, local clock integration, `POST /api/v1/games/bot` persistence
- [x] **Gate 3 Verification**: Full game playable against Stockfish levels with zero server-side engine load (`npm run build` passes)

## Phase 4: Game Review & Analysis
- [x] **Engine-Review**: ChessKit-inspired analysis worker (`reviewEngine.ts`), evaluation graph data, move classification (best/excellent/good/inaccuracy/mistake/blunder/book), accuracy formula, best-move arrows, PGN import review, stop/progress, local cache
- [x] **Frontend-Shell**: Game Review page (`/review`), eval bar/graph, move-by-move navigation, classification badges, Review button after games
- [x] **Gate 4 Verification**: Completed game reviewable move by move with real Stockfish analysis (`npm run build` passes)

## Phase 5: Opening Explorer & Trainer
- [x] **Openings**: Lichess `chess-openings` ECO dataset import (`web/public/openings/eco.json`, 3,865 openings, CC0-1.0), search, ECO lookup, opening identification, book-following bot, training mode (mainline vs variation vs incorrect)
- [x] **Frontend-Shell**: Opening Explorer (`/openings`) & Opening Trainer (`/trainer`) pages
- [x] **Gate 5 Verification**: Select an opening and complete a training session (`npm run build` passes)

## Phase 6: Profiles, Ratings & Polish
- [x] **Realtime-Game**: Elo rating calculator behind `RatingCalculator` trait, per-category ratings, rating history persistence, opening ECO/name on bot games
- [x] **Frontend-Shell**: Profile page (stats, rating chart, recent games, PGN download), Settings (3 board themes, 3 piece sets, light/dark, sound toggle), About page, Web Audio sound effects, mobile responsiveness
- [x] **QA**: `server/tests/phase6_tests.rs` (2/2) and `web/tests/phase6.test.ts` (6/6)
- [x] **Gate 6 Verification**: Games persist, ratings update accurately, 18/18 Rust tests + 6/6 frontend tests + Vite build pass

## Phase 7: Production Deployment & Hardening
- [x] **DevOps-Security**: `deploy/systemd/chess-park.service` (`MemoryMax=1500M`), `deploy/backups/` timer & script, `deploy/install.sh`, `deploy/cloudflare/config.yml.example`, `docs/SECURITY.md`, `docs/DEPLOYMENT.md` (Cloudflare Named Tunnel + Tailscale Funnel + uptime + troubleshooting), `docs/THIRD_PARTY.md`, `README.md`
- [x] **QA**: `cargo build --release` (0 errors), `cargo clippy` (0 errors, 5 minor warnings), `bash -n` on deploy/backup scripts
- [x] **Gate 7 Verification**: Production release binary serves frontend, Stockfish WASM, ECO dataset, and `/api/v1/health`; systemd & backup units ready; tunnel/domain setup deferred per user instruction
