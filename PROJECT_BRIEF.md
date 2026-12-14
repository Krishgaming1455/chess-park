# PROJECT BRIEF: CHESS PARK
### A self-hosted, always-online multiplayer chess community

> **How to use this file:** save it as `docs/PROJECT_BRIEF.md` in an empty project folder, then tell the agent:
> *"Use Swarm. Read docs/PROJECT_BRIEF.md fully and follow Section 0 and Section 20 exactly. Do not write application code until I approve the plan."*

---

## 0. SWARM OPERATING RULES (read first)

This project is built by a swarm of agents. These rules override everything else on conflict.

### 0.1 Lead agent (Architect)
One agent is the **Lead**. It alone:
- Runs Phase 0 (inspection and planning).
- Writes and freezes the **contracts** (Section 0.3).
- Assigns work, resolves conflicts, merges results, and runs final verification.
- Maintains `docs/CHECKLIST.md`.

### 0.2 Worker agents and file ownership
Each worker owns specific folders. **A worker must never edit files it does not own.** If it needs a change elsewhere, it asks the Lead.

| Agent | Owns | Responsibility |
|---|---|---|
| **Backend-Core** | `server/src/{main.rs,config,auth,database,models,middleware,routes}`, `server/migrations` | Axum server, SQLite, migrations, guest auth, sessions, health endpoint, static serving, security middleware |
| **Realtime-Game** | `server/src/{websocket,game,clock,rating}`, `server/tests` | Lobby, challenges, WebSocket protocol, server-authoritative game state and clocks, reconnection, spectating, ratings |
| **Frontend-Shell** | `web/src/{pages,components,hooks,services,store,styles}` (except engine and review code) | App shell, lobby, game page, profile, settings, themes, responsive layout, sounds |
| **Engine-Review** | `web/src/{workers,chess}`, `web/public/engine` | Stockfish WASM worker, bots, game review, move classification, accuracy, evaluation graph |
| **Openings** | `web/src/openings`, `web/public/openings` | ECO dataset import, explorer, trainer, book-following bot |
| **DevOps-Security** | `deploy/`, `docs/{DEPLOYMENT,SECURITY}.md`, `.env.example` | systemd units, install script, backups, Cloudflare Tunnel docs, hardening |
| **QA** | `web/tests`, `server/tests` (read all, write tests only) | Test plans, integration tests, acceptance verification per phase |

### 0.3 Contracts first (prevents merge chaos)
Before any worker starts, the Lead writes and **freezes** these files, which every agent treats as the source of truth:
- `docs/CONTRACTS.md`: database schema, REST API, WebSocket protocol (message types, payloads, sequence numbers, error codes), shared TypeScript and Rust types.
- `docs/ARCHITECTURE.md`

Changing a contract after the freeze requires the Lead's approval and a changelog entry. Frontend and backend work in parallel against the contract, not against each other's unfinished code.

### 0.4 Phases are gates
Workers run in parallel **inside** a phase. No phase starts until the previous phase's acceptance criteria pass (Section 17). The Lead verifies by actually running things, not by reading code.

### 0.5 Reporting
Every worker finishes a task with: files changed, how it was tested, what is incomplete. The Lead records it in `docs/CHECKLIST.md`.

---

## 1. ROLE AND OBJECTIVE

Build **Chess Park**, a production-quality, self-hosted chess platform that runs on my **Ubuntu** computer and is publicly reachable through **one permanent URL**. Think of a lightweight mix of Chess.com and Lichess built around instant guest access and a small, always-available community.

Anyone must be able to:
- Open the public URL and instantly receive a guest identity.
- Join the lobby, challenge another player, and play without registration.
- Play against Stockfish bots and practice openings.
- Review completed games.
- Keep a persistent history and rating.

**Core philosophy: zero friction.** A first-time visitor should be playing within about 5 seconds. No mandatory login, email, verification, or subscription.

This is a real application, not a prototype.

---

## 2. TECHNICAL ARCHITECTURE

### Backend
- Rust, Tokio, Axum (HTTP and WebSockets), SQLite via SQLx, Shakmaty (chess rules and PGN), Serde, `tracing`, `anyhow` and `thiserror`.

### Frontend
- React + TypeScript + Vite, Tailwind CSS, Chessground or react-chessboard, WebSocket client, mobile-first responsive design.

### Engine
- Stockfish compiled to WebAssembly, running in Web Workers. **No server-side engine calculations.** Configurable depth and strength. The engine must never block the UI.

### Hosting
- Ubuntu, Rust release binary serving the built static frontend, SQLite stored outside the source directory, systemd for startup and supervision, Cloudflare Tunnel for permanent public access.

### Overview
- **Browser:** React app, board, WebSocket client, Stockfish worker.
- **Ubuntu server:** one Rust application (HTTP, WebSocket manager, game manager, auth, clocks, SQLite, ratings, static files).
- **External:** Cloudflare Tunnel and a permanent domain or subdomain.

Keep it modular. One Rust application, no microservices.

---

## 3. GUEST IDENTITY AND AUTHENTICATION

### Automatic guest creation (first visit)
1. Generate a cryptographically secure guest ID and auth token.
2. Assign a random username (e.g. SwiftKnight42, SilentBishop19).
3. Store the token in an **HttpOnly, Secure, SameSite cookie**.
4. Create the database record.
5. Restore the identity automatically on later visits.

Do **not** use localStorage for authentication. Use it only for non-sensitive preferences.

### Persistent identity
Returning visitors keep username, rating, history, statistics, and preferences.

### Optional account claiming
Guests may claim their random name or pick another available one. Requirements: unique names, validation, basic profanity filter, optional password hashed with **Argon2id**, **no email, no verification**. Never force an account to play.

### Abuse prevention
Record IP address, user agent, creation time, and last activity, used only as an abuse signal, never as authentication. Collect no unnecessary device data. Websites cannot read MAC addresses, so do not attempt it.

### Discord in-app browser caveat
Links opened from Discord on mobile may open in an in-app browser that does not share cookies with the main browser. The guest flow must still work there. Show a small notice that the guest identity is tied to this browser, with an option to claim a username so the player can return from anywhere.

---

## 4. MULTIPLAYER CHESS

### Public lobby
Online player count, open challenges, active games, recently completed games, **Quick Play**, **Create Challenge**. Joining a challenge must not need a page refresh.

### Time controls
1+0 (bullet), 3+0 and 5+0 (blitz), 10+0 and 15+10 (rapid), unlimited (casual). The clock is **server-authoritative**; the browser is never trusted for official time.

### Game creation
Public and private challenges, friend invitation links (cryptographically random IDs), white/black/random color, cancellation, expiration.

### Live game
Legal move validation, real-time broadcast, check, checkmate, stalemate, threefold repetition, fifty-move rule, insufficient material, draw offers, resignation, timeout, rematch, disconnection handling, reconnection after refresh, spectator mode.

### WebSocket protocol
Structured messages, each with a type, game ID, sequence number where appropriate, and a validated payload. The server validates **every** move with Shakmaty and never trusts client board state. Reject replayed or stale moves.

### Reconnection
On refresh or brief disconnect: preserve the game and clock, allow reconnect via the guest identity, restore full state, notify the opponent. Use a reasonable grace period. Do not auto-lose a player for a temporary disconnect.

---

## 5. STOCKFISH BOTS

Browser-based Stockfish in Web Workers, eight levels:

| Level | Approx. strength |
|---|---:|
| 1 | 400 |
| 2 | 700 |
| 3 | 1000 |
| 4 | 1300 |
| 5 | 1600 |
| 6 | 1900 |
| 7 | 2300 |
| 8 | 2800 |

Combine UCI_LimitStrength, UCI_Elo, Skill Level, depth, and movetime. Do not claim these guarantee exact Elo.

Bot behavior: difficulty selection, randomized openings, natural thinking delays, optional human-like inaccuracies at low levels, clock integration, sensible resign and draw behavior. Terminate workers when no longer needed. The Rust server never runs Stockfish.

---

## 6. OPENING EXPLORER AND TRAINER

Use the Lichess `chess-openings` ECO dataset. Support search, ECO codes, names, main variations, PGN import/export.

Starter openings: Italian, Ruy Lopez, Sicilian, Sicilian Najdorf, Queen's Gambit, London System, King's Indian, French, Caro-Kann.

Training mode: pick an opening, view the start position, play the main line, practice against a book-following bot, get feedback when leaving theory, restart or explore alternatives. Clearly distinguish mainline moves, common variations, and incorrect moves. Store the opening with completed games when identifiable.

---

## 7. GAME REVIEW AND ANALYSIS

A ChesKit-inspired review, run locally with Stockfish WASM, available via a **Review** button after every game.

Features: evaluation graph, move-by-move navigation, best-move arrows and suggestions, position evaluation, opening identification, move classification (best, excellent, good, inaccuracy, mistake, blunder), accuracy estimates for both players.

Classification uses evaluation differences with configurable thresholds that account for winning, losing, and balanced positions. Document the accuracy formula and do not claim it matches Chess.com's proprietary one.

Performance: Web Workers, stop button, progress display, local caching where practical, non-blocking navigation, support for reviewing saved PGNs.

### ChesKit licensing
ChesKit (chesskit.org) is GPL-3.0. Inspect the license, decide whether reuse is appropriate, preserve required notices if reused, or re-implement the concepts independently. **Record the decision in README.md.** Do not copy assets or code without permission.

---

## 8. HISTORY AND PROFILES

Persist every completed game: ID, players, result, PGN, SAN moves, time control, start and end timestamps, opening, ratings before and after, termination reason.

Profile page: username, current and highest rating, games, wins, losses, draws, win %, recent games, rating history. Users can replay games, download PGN, see previous opponents, open reviews.

Rating: Elo first, behind a clean interface so Glicko-2 can replace it later. Separate ratings per time-control category. No rating changes from invalid or unfinished games. Document the calculation.

---

## 9. SOUND

Subtle effects: move, capture, check, castle, game start, game end, low time. Small, royalty-free or properly licensed files, no background music, mute toggle that persists, respect browser autoplay restrictions.

---

## 10. UI / UX

Must look like a professional chess product, not a generic dashboard.

- Dark theme by default, optional light theme, one accent color, clean typography, consistent spacing, subtle animation, clear hierarchy.
- **Desktop:** large board, player info, clocks, move list, game actions.
- **Mobile (most Discord users):** board fits the viewport, no horizontal scrolling, large touch targets, easy clocks, compact move list.
- **Pages:** Home/Lobby, Multiplayer Game, Play vs Bot, Opening Explorer, Opening Trainer, Game Review, Profile, Settings, About.
- **Customization:** 2 to 3 board themes, 2 to 3 piece sets, sound toggle, light/dark, persistent preferences. Nothing more in v1.
- **Chat:** skip in the first release.

---

## 11. SECURITY

Treat it as a public production service.

- **Auth:** secure tokens, secure cookies, Argon2id, session expiry and rotation, no session fixation.
- **HTTP:** CSP, appropriate CORS, X-Content-Type-Options, Referrer-Policy, HTTPS via Cloudflare.
- **API/WebSocket:** per-IP rate limits, message size limits, message validation, connection limits, authorization on protected actions, game access control, replay protection.
- **Database:** parameterized queries, migrations, foreign keys, transactional game updates, safe backups.
- **Privacy:** never expose tokens, password hashes, private IPs, or internal paths. Never log passwords or tokens.

### Real client IP behind Cloudflare
Because of the tunnel, the server sees only 127.0.0.1. Read the visitor IP from `CF-Connecting-IP`, trusted **only** when the request comes from the local cloudflared process. Rate limiting and abuse logs must use this IP, otherwise all users share one limit.

---

## 12. HOSTING AND PERMANENT PUBLIC ACCESS

Critical. Chess Park runs continuously on my Ubuntu machine at one permanent URL. No temporary URLs in production.

### Cloudflare Tunnel
Use a **named tunnel** with `cloudflared`: install, authenticate, create the tunnel, configure a permanent DNS hostname, route it to `http://127.0.0.1:8080`, install as a systemd service, enable auto-start. No port forwarding; assume CGNAT.

Document the difference between a named tunnel, a permanent DNS hostname, and a temporary `trycloudflare` URL (the free `cloudflared tunnel --url ...` mode, whose URL changes on every restart).

**Domain:** a named tunnel needs a domain managed in Cloudflare. Do not invent credentials or assume I own a domain. Explain exactly what I must configure manually, and **do not proceed with tunnel steps until I confirm I have a domain.**

### Application service
`chess-park.service`: dedicated non-root user, auto-start, `Restart=always` (or equivalent), working directory, environment file, SQLite permissions, structured logging, graceful shutdown.

### Database and backups
- Data in `/var/lib/chess-park/` (database, backups, persistent data). Never inside the source directory.
- Daily SQLite backup via a systemd timer: consistent snapshots, timestamped files, configurable retention, error logging, backup verification.

### Install script `deploy/install.sh`
1. Check dependencies. 2. Build frontend. 3. Build Rust release. 4. Create service user. 5. Create directories. 6. Set permissions. 7. Install systemd units. 8. Configure environment. 9. Run migrations. 10. Enable and start. 11. Verify the local health endpoint.

Idempotent where practical. **Never overwrite an existing database or user config without explicit confirmation.**

### PC uptime
Document how to prevent automatic suspend, idle sleep, and lid-triggered suspend (e.g. masking sleep targets, `HandleLidSwitch=ignore` for laptops), with safe commands and consequences. **Do not silently change system-wide power settings.** State that availability depends on the computer, internet, router, and Cloudflare staying up.

---

## 13. CONFIGURATION

One central config via `.env`, plus `.env.example`: host, port, database location, public hostname, environment, cookie settings, rate limits, log level, backup retention, session expiry. Never commit secrets. Validate at startup and fail with clear errors.

---

## 14. PROJECT STRUCTURE

```
chess-park/
├── server/
│   ├── src/ (main.rs, config/, routes/, websocket/, auth/, game/, clock/,
│   │         rating/, database/, models/, middleware/)
│   ├── migrations/
│   ├── tests/
│   └── Cargo.toml
├── web/
│   ├── src/ (components/, pages/, hooks/, services/, chess/, workers/,
│   │         openings/, store/, styles/)
│   ├── public/
│   └── package.json
├── deploy/ (systemd/, backups/, install.sh, cloudflare/)
├── docs/ (PROJECT_BRIEF.md, CHECKLIST.md, CONTRACTS.md, ARCHITECTURE.md,
│          API.md, SECURITY.md, DEPLOYMENT.md, THIRD_PARTY.md)
├── .env.example
├── .gitignore
└── README.md
```
Adjust only with technical justification, keeping clear separation of responsibilities.

---

## 15. CODE QUALITY AND TESTING

**Avoid:** giant files, excessive abstraction, duplicated logic, needless dependencies, hardcoded secrets, mocks presented as finished features, placeholder buttons, fake player counts, simulated multiplayer, hardcoded results, unhandled errors.

**Rust:** rustfmt, Clippy clean, structured tracing, meaningful error types, migrations, proper async synchronization, clear module boundaries.

**Tests:** legal and illegal moves, checkmate, stalemate, draw conditions, clocks, timeouts, reconnection, ratings, guest auth, database persistence.

**Integration:** two WebSocket clients play a full game. Verify both receive moves, invalid moves are rejected, clocks update correctly, completion is synchronized, the result is persisted, and both can reconnect.

**Frontend:** component tests, board interaction, WebSocket state handling, mobile layout, review navigation.

---

## 16. PERFORMANCE

It runs on a personal machine. Keep resource use low: no server-side Stockfish, no unnecessary background services, efficient WebSockets, SQLite connection pooling and indexes, no database polling, no leaks in long sessions, cleanup of abandoned games and connections, few frontend dependencies, lazy-load non-essential pages and engine assets. Document expected resource usage and limits.

### Stockfish WASM and browser headers
Multi-threaded Stockfish WASM needs SharedArrayBuffer, which requires `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. Either serve those headers (keeping CSP and all assets compatible) or use the single-threaded build. **State which choice was made and why**, and verify on mobile Safari and Chrome.

---

## 17. PHASES AND ACCEPTANCE CRITERIA

### Phase 0: Architecture and planning (Lead only)
Inspect the environment (Rust, Node, npm, SQLite, Ubuntu versions), identify compatibility issues, produce the architecture, schema, WebSocket protocol, dependency list, risks, and milestone checklist. Write and freeze `docs/CONTRACTS.md`.
**Present for my approval. Do not implement until I approve.**

### Phase 1: Backend foundation
*Backend-Core, DevOps-Security (config and scaffolding), Frontend-Shell (skeleton app) in parallel.*
Axum server, SQLite, migrations, config, guest auth, sessions, static serving, health endpoint.
**Acceptance:** server starts; guest identity auto-created; returning guest keeps identity; persistence works; health endpoint responds.

### Phase 2: Multiplayer
*Realtime-Game, Frontend-Shell, QA in parallel.*
Lobby, public and private challenges, WebSockets, authoritative game state, clocks, validation, reconnection, spectating.
**Acceptance:** two independent browser sessions complete a real game.

### Phase 3: Stockfish bots
*Engine-Review, Frontend-Shell.*
**Acceptance:** a full game against each of the 8 levels with no server-side engine work.

### Phase 4: Game review
*Engine-Review, Frontend-Shell.*
**Acceptance:** a completed game is reviewable move by move with real Stockfish analysis.

### Phase 5: Opening trainer
*Openings, Frontend-Shell.*
**Acceptance:** select an opening and complete a training session.

### Phase 6: Profiles and polish
*Realtime-Game (ratings), Frontend-Shell, QA.*
Ratings, history, profiles, sounds, board and piece themes, light/dark, responsive fixes.
**Acceptance:** games persist correctly; profiles show accurate statistics.

### Phase 7: Production deployment
*DevOps-Security, QA.*
Production builds, systemd service, install script, tunnel docs, backups, startup verification, hardening.
**Acceptance:** after rebooting Ubuntu, the app starts automatically and is reachable at the permanent hostname.

---

## 18. DEVELOPMENT RULES (mandatory)

1. Never skip milestones.
2. Never claim a feature works without testing it.
3. Never replace real functionality with a mock.
4. Never silently remove implemented features.
5. No unnecessary architectural complexity.
6. Keep documentation in sync with the code.
7. Run relevant tests after every milestone.
8. Fix existing errors before moving forward.
9. Preserve database compatibility when changing schemas.
10. Explain important technical decisions.
11. Never expose secrets in code or logs.
12. Ask approval before destructive operations.
13. Do not make unnecessary changes to my Ubuntu system.
14. Do not assume Cloudflare credentials or domain ownership.
15. Do not add features that are not in this brief without asking.
16. Keep dependencies few and well maintained.

If something cannot be implemented properly, say why instead of pretending it is finished. Maintain `docs/CHECKLIST.md` so progress survives across sessions, and re-read this brief and the checklist at the start of every session.

---

## 19. THIRD-PARTY LICENSES

For every third-party asset (Stockfish, Chessground or react-chessboard, piece sets, sounds, ECO data, ChesKit if reused), record source, version, and license in `docs/THIRD_PARTY.md`. Stockfish and Chessground are GPL: state how that affects this project's own license.

---

## 20. FINAL DELIVERABLES AND FIRST RESPONSE

### Final deliverables
Working source (Rust backend, React frontend), migrations, Stockfish WASM integration, automated tests, `.env.example`, systemd service files, backup service and timer, install script, Cloudflare Tunnel instructions, README, security docs, troubleshooting guide. The final app must be **usable, not merely compilable.**

### First response (Lead agent only)
**Do not generate application code.** Provide:
1. A concise architecture overview.
2. A proposed database schema.
3. A proposed WebSocket protocol.
4. Major technical risks.
5. A milestone-by-milestone plan showing which worker agent does what, including the file-ownership table.
6. Any questions to resolve before development (including whether I own a domain).

Then **wait for my approval** before starting Phase 1.

**The goal: a lightweight, reliable, genuinely functional public chess park that anyone can play on without creating an account.**
