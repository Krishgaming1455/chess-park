# Third-Party Components & Licenses

This document records the source, version, and license of third-party assets and key dependencies used by **Chess Park**, and explains how copyleft licenses affect the project.

---

## 1. Engine, Board, Opening Data & Chess Libraries

| Asset / Library | Version | Source | License | Where Used |
|---|---|---|---|---|
| **Stockfish** (`lite-single` WASM) | `19.0.2` | [nmrugg/stockfish.js](https://github.com/nmrugg/stockfish.js) (npm `stockfish`) | **GPL-3.0** | `web/public/engine/stockfish-19-lite-single.{js,wasm}` |
| **Chessground** | `^9.2.1` | [lichess-org/chessground](https://github.com/lichess-org/chessground) | **GPL-3.0** | `web/package.json` (`web/src/components/ChessBoard.tsx`) |
| **Lichess `chess-openings`** | commit `48a8c0e7` | [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings) | **CC0-1.0** | `web/public/openings/eco.json` |
| **chess.js** | `^1.4.0` | [jhlywa/chess.js](https://github.com/jhlywa/chess.js) | **BSD-2-Clause** | `web/package.json` |
| **shakmaty** | `0.30` | [niklasf/shakmaty](https://github.com/niklasf/shakmaty) | **GPL-3.0-or-later** | `server/Cargo.toml` |

> [!NOTE]
> **ChessKit:** Chess Park's Game Review UI and analysis logic are a **clean-room re-implementation** inspired by ChessKit's (`https://chesskit.org/`) UX concepts. No ChessKit source code or assets were copied.

---

## 2. Key Rust Backend Crates (`server/Cargo.toml`)

| Crate | Version | License | Purpose |
|---|---|---|---|
| `axum` | `0.7` | MIT | HTTP & WebSocket server |
| `axum-extra` | `0.9` | MIT | Cookie extraction & jar |
| `tokio` | `1` | MIT | Async runtime |
| `tower` / `tower-http` | `0.5` / `0.6` | MIT | Middleware, static file serving, tracing |
| `sqlx` | `0.8` | MIT / Apache-2.0 | SQLite async pool & migrations |
| `argon2` | `0.5` | MIT / Apache-2.0 | Argon2id password hashing |
| `serde` / `serde_json` | `1` | MIT / Apache-2.0 | JSON serialization |
| `tracing` / `tracing-subscriber` | `0.1` / `0.3` | MIT | Structured logging |
| `sha2`, `rand`, `uuid`, `chrono`, `time`, `hex`, `thiserror`, `dotenvy`, `http` | see `Cargo.toml` | MIT / Apache-2.0 | Hashing, CSPRNG, IDs, time, errors, config |

---

## 3. Key Frontend Packages (`web/package.json`)

| Package | Version | License | Purpose |
|---|---|---|---|
| `react` / `react-dom` | `^19.1.0` | MIT | UI framework |
| `react-router-dom` | `^7.6.0` | MIT | Client-side routing |
| `lucide-react` | `^0.511.0` | ISC | UI icons |
| `tailwindcss` | `^4.1.7` | MIT | Styling |
| `vite` / `@vitejs/plugin-react` | `^6.3.5` / `^4.4.1` | MIT | Bundler & dev server |
| `typescript` | `^5.8.3` | Apache-2.0 | Type checking |

Sound effects (`web/src/services/sound.ts`) are synthesized in-browser via the Web Audio API (no external audio files).

---

## 4. How GPL-3.0 Affects Chess Park's License

- **Backend:** The Rust server binary (`chess-park-server`) statically links `shakmaty` (`GPL-3.0-or-later`).
- **Frontend:** The web bundle incorporates `chessground` (`GPL-3.0`) and distributes `stockfish-19-lite-single` WASM (`GPL-3.0`).
- **Impact:** Under the terms of the GNU General Public License v3.0, distributing Chess Park (either source or compiled binaries/bundles) requires the combined work to be licensed under **GPL-3.0** (or **GPL-3.0-or-later**). All copyright notices, license texts, and corresponding source code for Chess Park and its GPL-licensed components must be preserved and made available to recipients.
