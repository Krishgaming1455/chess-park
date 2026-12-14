# Chess Park — Milestone Checklist

> Maintained by the Lead Agent. Updated after every worker report and phase gate.

## Phase 0: Architecture & Planning (Lead Only)
- [x] Inspect environment (Ubuntu 22.04.5, Rust 1.100.0, Cargo 1.100.0, Node missing, sqlite3 CLI missing)
- [x] Write `docs/ARCHITECTURE.md`
- [x] Write & freeze `docs/CONTRACTS.md`
- [x] Write `docs/CHECKLIST.md`
- [ ] Present plan to user and receive approval

## Phase 1: Backend Foundation & Skeleton
- [ ] Install Node.js 20+ LTS & npm in environment (prerequisite)
- [ ] **DevOps-Security**: `.env.example`, `.gitignore`, config validation scaffolding
- [ ] **Backend-Core**: Cargo workspace (`server/`), SQLite pool + migrations, `/api/v1/health`, guest auto-creation (`/api/v1/me`), claim/login/logout, security headers, `CF-Connecting-IP` extractor, static SPA serving
- [ ] **Frontend-Shell**: Vite + React + TypeScript + Tailwind skeleton (`web/`), routing, theme tokens, API client, `/api/v1/me` bootstrap + Discord in-app browser notice
- [ ] **Gate 1 Verification**: Server starts, health endpoint responds, guest identity auto-created & persisted across requests

## Phase 2: Multiplayer Chess
- [ ] **Realtime-Game**: Lobby state, public/private challenges, `/ws` protocol, Shakmaty move validation, server-authoritative clocks, draw/resign/timeout/rematch, reconnection grace period, spectating
- [ ] **Frontend-Shell**: Lobby page, Quick Play, Create Challenge, Invite link flow, Live Game page with Chessground, clocks, move list, game actions, reconnection banner
- [ ] **QA**: Integration tests for two WebSocket clients playing a full game, invalid move rejection, clock updates, reconnection, persistence
- [ ] **Gate 2 Verification**: Two independent browser sessions complete a real game

## Phase 3: Stockfish Bots
- [ ] **Engine-Review**: Single-threaded Stockfish WASM in Web Worker, 8 difficulty levels (400–2800), UCI_LimitStrength/Elo/Skill Level/depth/movetime, randomized openings, natural thinking delay, clean worker termination
- [ ] **Frontend-Shell**: Play vs Bot page, level selector, color choice, local clock integration
- [ ] **Gate 3 Verification**: Full game playable against Stockfish levels with zero server-side engine load

## Phase 4: Game Review & Analysis
- [ ] **Engine-Review**: ChesKit-inspired analysis worker, evaluation graph data, move classification (best/excellent/good/inaccuracy/mistake/blunder), accuracy formula, best-move arrows, PGN import review, stop/progress
- [ ] **Frontend-Shell**: Game Review page, eval bar/graph, move-by-move navigation, classification badges, Review button after games
- [ ] **Gate 4 Verification**: Completed game reviewable move by move with real Stockfish analysis

## Phase 5: Opening Explorer & Trainer
- [ ] **Openings**: Lichess `chess-openings` ECO dataset import, search, ECO lookup, opening identification, book-following bot, training mode (mainline vs variation vs mistake)
- [ ] **Frontend-Shell**: Opening Explorer & Opening Trainer pages
- [ ] **Gate 5 Verification**: Select an opening and complete a training session

## Phase 6: Profiles, Ratings & Polish
- [ ] **Realtime-Game**: Elo rating calculator behind `RatingCalculator` trait, per-category ratings, rating history persistence
- [ ] **Frontend-Shell**: Profile page (stats, rating chart, recent games, PGN download), Settings (2–3 board themes, 2–3 piece sets, light/dark, sound toggle), About page, sound effects, mobile responsiveness audit
- [ ] **QA**: Frontend component tests & end-to-end verification
- [ ] **Gate 6 Verification**: Games persist, ratings update accurately, profiles & themes work on desktop and mobile

## Phase 7: Production Deployment & Hardening
- [ ] **DevOps-Security**: `deploy/systemd/chess-park.service`, `deploy/backups/` timer & script, `deploy/install.sh`, `deploy/cloudflare/` docs, `docs/SECURITY.md`, `docs/DEPLOYMENT.md`, `docs/THIRD_PARTY.md`, `README.md`
- [ ] **QA**: Production build & startup verification, security & rate-limit tests
- [ ] **Gate 7 Verification**: Production binary serves frontend, systemd & backup units validated, Cloudflare Tunnel guide ready (awaiting user domain confirmation)
