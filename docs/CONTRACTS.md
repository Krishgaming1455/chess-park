# Chess Park — Frozen Contracts (v1.2)

> **Status:** FROZEN (Phase 0 + User Amendments + v1.2 Social & Analysis). Any change requires Lead approval and a changelog entry at the bottom of this document.
> Frontend and backend workers build against this contract in parallel.

---

## 1. Database Schema (SQLite)

SQLite pragmas enforced on every connection / pool init:
- `PRAGMA journal_mode = WAL;`
- `PRAGMA foreign_keys = ON;`
- `PRAGMA busy_timeout = 5000;`
- `PRAGMA synchronous = NORMAL;`

### `users`
```sql
CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    is_claimed INTEGER NOT NULL DEFAULT 0,
    password_hash TEXT,
    rating_bullet INTEGER NOT NULL DEFAULT 1200,
    rating_blitz INTEGER NOT NULL DEFAULT 1200,
    rating_rapid INTEGER NOT NULL DEFAULT 1200,
    peak_bullet INTEGER NOT NULL DEFAULT 1200,
    peak_blitz INTEGER NOT NULL DEFAULT 1200,
    peak_rapid INTEGER NOT NULL DEFAULT 1200,
    games_played INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    losses INTEGER NOT NULL DEFAULT 0,
    draws INTEGER NOT NULL DEFAULT 0,
    created_ip TEXT,
    created_ua TEXT,
    last_ip TEXT,
    last_ua TEXT,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
);
```

### `sessions`
Guest sessions use a **sliding expiry of 6 months (180 days)** with periodic token rotation.
```sql
CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_ip TEXT,
    created_ua TEXT,
    created_at TEXT NOT NULL,
    rotated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL
);
CREATE INDEX idx_sessions_user_id ON sessions(user_id);
CREATE INDEX idx_sessions_expires_at ON sessions(expires_at);
```

### `challenges`
```sql
CREATE TABLE challenges (
    id TEXT PRIMARY KEY,
    creator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    time_control TEXT NOT NULL,       -- "1+0" | "3+0" | "5+0" | "10+0" | "15+10" | "unlimited"
    category TEXT NOT NULL,           -- "bullet" | "blitz" | "rapid" | "unlimited"
    rated INTEGER NOT NULL DEFAULT 1, -- 0 | 1
    color_pref TEXT NOT NULL,         -- "white" | "black" | "random"
    is_public INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL,             -- "open" | "accepted" | "cancelled" | "expired"
    game_id TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
);
CREATE INDEX idx_challenges_status_public ON challenges(status, is_public);
CREATE INDEX idx_challenges_creator ON challenges(creator_id, status);
```

### `games`
Supports both human PvP games and client-played Stockfish bot games (`opponent_type = 'bot'`, `bot_level = 1..8`, unrated).
Live games persist every accepted move and clock snapshot (`white_ms`, `black_ms`, `last_move_at`) so server restarts restore unfinished games without data loss.
```sql
CREATE TABLE games (
    id TEXT PRIMARY KEY,
    white_id TEXT REFERENCES users(id),          -- NULL when white is a bot
    black_id TEXT REFERENCES users(id),          -- NULL when black is a bot
    opponent_type TEXT NOT NULL DEFAULT 'human', -- "human" | "bot"
    bot_level INTEGER,                           -- 1..8 when opponent_type = "bot"
    time_control TEXT NOT NULL,
    category TEXT NOT NULL,
    rated INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL,                        -- "active" | "completed" | "aborted"
    result TEXT,                                 -- "1-0" | "0-1" | "1/2-1/2" | "*"
    termination TEXT,                            -- "checkmate" | "resignation" | "timeout" | "stalemate" | "insufficient_material" | "threefold_repetition" | "fifty_move_rule" | "draw_agreement" | "abandoned" | "aborted"
    initial_fen TEXT NOT NULL,
    final_fen TEXT NOT NULL,
    pgn TEXT NOT NULL DEFAULT '',
    moves_json TEXT NOT NULL DEFAULT '[]',       -- JSON array of MoveRecord
    white_ms INTEGER NOT NULL DEFAULT 0,
    black_ms INTEGER NOT NULL DEFAULT 0,
    last_move_at TEXT,
    opening_eco TEXT,
    opening_name TEXT,
    white_rating_before INTEGER,
    black_rating_before INTEGER,
    white_rating_after INTEGER,
    black_rating_after INTEGER,
    started_at TEXT NOT NULL,
    ended_at TEXT
);
CREATE INDEX idx_games_white_id ON games(white_id, started_at DESC);
CREATE INDEX idx_games_black_id ON games(black_id, started_at DESC);
CREATE INDEX idx_games_status ON games(status);
```

### `rating_history`
```sql
CREATE TABLE rating_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    category TEXT NOT NULL,           -- "bullet" | "blitz" | "rapid"
    rating_before INTEGER NOT NULL,
    rating_after INTEGER NOT NULL,
    recorded_at TEXT NOT NULL
);
CREATE INDEX idx_rating_history_user_cat ON rating_history(user_id, category, recorded_at ASC);
```

### `friendships` (v1.2)
```sql
CREATE TABLE friendships (
    id TEXT PRIMARY KEY,
    requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    addressee_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL, -- "pending" | "accepted" | "declined"
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(requester_id, addressee_id)
);
CREATE INDEX idx_friendships_addressee ON friendships(addressee_id, status);
CREATE INDEX idx_friendships_requester ON friendships(requester_id, status);
```

### `game_chat_messages` (v1.2)
```sql
CREATE TABLE game_chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sender_username TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX idx_game_chat_game_id ON game_chat_messages(game_id, id ASC);
```

---

## 2. Security, Origin Checks, Argon2id & Abuse Caps

### 2.1 Origin Validation (CSRF & CSWSH Protection)
- Validate the `Origin` header on WebSocket upgrade (`GET /ws`) and on **all state-changing REST requests** (`POST`, `PUT`, `PATCH`, `DELETE`).
- Allowed origins: `PUBLIC_ORIGIN` (derived from `PUBLIC_HOSTNAME`, e.g. `https://chess.example.com` or `http://127.0.0.1:8080`) plus `http://localhost:8080` / `http://127.0.0.1:8080` when `APP_ENV=development`.
- Missing or mismatched `Origin` returns `403 Forbidden` (`ORIGIN_MISMATCH`).

### 2.2 Argon2id Tuning (2-Core i5-7200U Budget)
- All Argon2id hashing and verification runs inside `tokio::task::spawn_blocking`.
- Parameters tuned for ~100–250 ms on i5-7200U: `m_cost = 19456` (19 MiB), `t_cost = 2`, `p_cost = 1`.
- Concurrent Argon2id operations are capped by a `tokio::sync::Semaphore` (`MAX_CONCURRENT_HASHES=2`).

### 2.3 Abuse & Resource Caps (Configurable via `.env`)
- `MAX_WS_CONNECTIONS_TOTAL` (default `200`)
- `MAX_WS_CONNECTIONS_PER_IP` (default `10`)
- `MAX_ACTIVE_GAMES_TOTAL` (default `100`)
- `MAX_ACTIVE_GAMES_PER_USER` (default `2`)
- `MAX_OPEN_CHALLENGES_PER_USER` (default `3`)
- `MAX_SPECTATORS_PER_GAME` (default `50`)
- `MAX_RATED_GAMES_SAME_PAIR_PER_DAY` (default `5`)
- `MAX_RATED_GAMES_SAME_IP_PER_DAY` (default `5`)

### 2.4 Rating Integrity
- Games aborted before both players have moved (`moves.len() < 2`) are always **unrated** (`rated = 0`).
- Rated games between the same two accounts or between accounts sharing a client IP are capped at `MAX_RATED_GAMES_SAME_PAIR_PER_DAY` / `MAX_RATED_GAMES_SAME_IP_PER_DAY` per 24h; subsequent games in the same day run as unrated (`rated = 0`).

---

## 3. REST API (`/api/v1`)

All responses use JSON (`application/json`). Errors return:
```json
{ "error": { "code": "ERROR_CODE", "message": "Human readable message" } }
```

### Health & System
- `GET /api/v1/health` -> `200 OK`
  `{ "status": "ok", "db": "ok", "version": "0.1.0", "uptimeSeconds": 123 }`

### Auth & Identity
- `GET /api/v1/me` -> `200 OK` (auto-creates guest + sets `cp_session` cookie if missing/expired; slides 6-month expiry and rotates token periodically)
  Returns `UserProfile`:
  ```json
  {
    "id": "uuid",
    "username": "SwiftKnight42",
    "isClaimed": false,
    "ratings": { "bullet": 1200, "blitz": 1200, "rapid": 1200 },
    "peaks": { "bullet": 1200, "blitz": 1200, "rapid": 1200 },
    "stats": { "gamesPlayed": 0, "wins": 0, "losses": 0, "draws": 0 },
    "createdAt": "2026-12-14T09:30:00Z"
  }
  ```
- `POST /api/v1/auth/claim` -> `200 OK`
  Body: `{ "username": "MyName", "password": "optional-min-8-chars" }`
  Upgrades current guest account (validates length 3–20 `[a-zA-Z0-9_-]`, profanity filter, uniqueness). Rotates session cookie.
- `POST /api/v1/auth/login` -> `200 OK`
  Body: `{ "username": "MyName", "password": "..." }`
  Verifies Argon2id hash (in `spawn_blocking` + semaphore), issues new session cookie (session rotation).
- `POST /api/v1/auth/logout` -> `204 No Content`
  Deletes current session from DB, clears cookie.

### Lobby & Challenges
- `GET /api/v1/lobby` -> `200 OK`
  Returns `{ "onlineCount": 5, "openChallenges": ChallengeSummary[], "activeGames": ActiveGameSummary[], "recentGames": CompletedGameSummary[] }`
- `POST /api/v1/challenges` -> `201 Created`
  Body: `{ "timeControl": "5+0", "rated": true, "colorPref": "random", "isPublic": true }`
  Returns `ChallengeSummary` (including `id` for private invite link `/challenge/:id`). Enforces `MAX_OPEN_CHALLENGES_PER_USER`.
- `GET /api/v1/challenges/:id` -> `200 OK` -> `ChallengeSummary`
- `POST /api/v1/challenges/:id/accept` -> `200 OK` -> `{ "gameId": "abc123" }` (enforces `MAX_ACTIVE_GAMES_PER_USER` and `MAX_ACTIVE_GAMES_TOTAL`)
- `DELETE /api/v1/challenges/:id` -> `204 No Content` (creator only)

### Games & Profiles
- `GET /api/v1/games/:id` -> `200 OK` -> `GameDetail`
- `GET /api/v1/games/:id/pgn` -> `200 OK` (`application/x-chess-pgn`, `Content-Disposition: attachment`)
- `POST /api/v1/games/bot` -> `201 Created` (authenticated, Origin-checked)
  Body (max 64 KB, max 500 plies):
  ```json
  {
    "playerColor": "white",
    "botLevel": 3,
    "timeControl": "10+0",
    "result": "1-0",
    "termination": "checkmate",
    "moves": ["e2e4", "e7e5"]
  }
  ```
  Server validates every move from starting position with Shakmaty, builds canonical SAN/FEN/PGN, enforces `rated = 0`, `opponent_type = 'bot'`, and returns `{ "gameId": "..." }`.
- `GET /api/v1/users/:username` -> `200 OK` -> `PublicProfile` (profile, ratings, recent games including bot games, rating history, top opponents)

### Friends (v1.2)
- `GET /api/v1/friends` -> `200 OK` -> `{ "friends": FriendSummary[], "incoming": FriendRequestSummary[], "outgoing": FriendRequestSummary[] }`
- `POST /api/v1/friends/request` -> `201 Created` (Body: `{ "username": "Opponent" }`) -> `FriendRequestSummary`
- `POST /api/v1/friends/:id/accept` -> `200 OK` (addressee only)
- `POST /api/v1/friends/:id/decline` -> `200 OK` (addressee only)
- `DELETE /api/v1/friends/:id` -> `204 No Content` (either party; removes friendship or cancels pending request)

---

## 4. WebSocket Protocol (`/ws`)

Authenticated via `cp_session` cookie on upgrade + `Origin` header check. Rejects with `401` if unauthenticated, `403` on bad Origin, `503` if `MAX_WS_CONNECTIONS_TOTAL` or `MAX_WS_CONNECTIONS_PER_IP` exceeded.

Max message size: `16 KB`. Rate limit: `20 msgs/sec` per connection.

### Envelope
```ts
// Client -> Server
export type ClientWsMessage =
  | { type: "ping" }
  | { type: "lobby:subscribe" }
  | { type: "lobby:unsubscribe" }
  | { type: "game:join"; gameId: string }
  | { type: "game:leave"; gameId: string }
  | { type: "game:move"; gameId: string; uci: string; seq: number }
  | { type: "game:resign"; gameId: string }
  | { type: "game:draw_offer"; gameId: string }
  | { type: "game:draw_accept"; gameId: string }
  | { type: "game:draw_decline"; gameId: string }
  | { type: "game:rematch_offer"; gameId: string }
  | { type: "game:rematch_accept"; gameId: string }
  | { type: "game:chat"; gameId: string; text: string };

// Server -> Client
export type ServerWsMessage =
  | { type: "pong" }
  | { type: "error"; code: WsErrorCode; message: string; gameId?: string }
  | { type: "lobby:snapshot"; onlineCount: number; openChallenges: ChallengeSummary[]; activeGames: ActiveGameSummary[]; recentGames: CompletedGameSummary[] }
  | { type: "lobby:challenge_created"; challenge: ChallengeSummary }
  | { type: "lobby:challenge_removed"; challengeId: string }
  | { type: "lobby:challenge_accepted"; challengeId: string; gameId: string }
  | { type: "lobby:online_count"; onlineCount: number }
  | { type: "game:state"; state: LiveGameState }
  | { type: "game:move_accepted"; gameId: string; seq: number; move: MoveRecord; fen: string; whiteMs: number; blackMs: number; turn: "w" | "b"; inCheck: boolean }
  | { type: "game:move_rejected"; gameId: string; seq: number; reason: string }
  | { type: "game:ended"; gameId: string; result: GameResult; termination: TerminationReason; whiteRatingAfter?: number; blackRatingAfter?: number }
  | { type: "game:draw_offered"; gameId: string; by: "white" | "black" }
  | { type: "game:draw_declined"; gameId: string }
  | { type: "game:rematch_offered"; gameId: string; by: "white" | "black" }
  | { type: "game:rematch_created"; gameId: string; newGameId: string }
  | { type: "game:opponent_status"; gameId: string; connected: boolean; graceSecondsRemaining?: number }
  | { type: "game:chat_message"; gameId: string; message: ChatMessage };
```

### Clock Lag Handling, Startup Recovery & Dual Disconnect Policy
- **Clock lag handling**: Server monotonic `Instant` is authoritative. To account for network latency fairly without trusting client clocks, each move receives a bounded lag allowance of up to `150 ms` (`lag_compensation_ms = min(elapsed_ms, 150)`), and the first move of each player (`ply < 2`) does not consume clock time.
- **Startup recovery**: On server boot, all `status = 'active'` games are loaded from SQLite into memory with their persisted `white_ms`, `black_ms`, `moves_json`, and `final_fen`. Clocks resume from the persisted values starting at server boot (players are never penalized for server restart downtime).
- **Both players disconnected**: If both players disconnect from an active timed game, a `45s` grace timer runs. If neither reconnects before expiry: if `moves.len() < 2`, the game is `aborted` (`result = "*"`, unrated); otherwise it terminates as `abandoned` (`result = "1/2-1/2"`, unrated) so neither player is unfairly awarded a win.

### Error Codes (`WsErrorCode`)
`INVALID_PAYLOAD`, `RATE_LIMITED`, `NOT_FOUND`, `UNAUTHORIZED`, `ILLEGAL_MOVE`, `STALE_MOVE`, `NOT_YOUR_TURN`, `GAME_ALREADY_ENDED`, `CAPACITY_REACHED`.

---

## 5. Shared Domain Types (TypeScript & Rust Parity)

```ts
export type TimeControl = "1+0" | "3+0" | "5+0" | "10+0" | "15+10" | "unlimited";
export type TimeCategory = "bullet" | "blitz" | "rapid" | "unlimited";
export type ColorPref = "white" | "black" | "random";
export type OpponentType = "human" | "bot";
export type GameResult = "1-0" | "0-1" | "1/2-1/2" | "*";
export type TerminationReason =
  | "checkmate"
  | "resignation"
  | "timeout"
  | "stalemate"
  | "insufficient_material"
  | "threefold_repetition"
  | "fifty_move_rule"
  | "draw_agreement"
  | "abandoned"
  | "aborted";

export interface MoveRecord {
  ply: number;
  uci: string;
  san: string;
  fen: string;
  whiteMs: number;
  blackMs: number;
}

export interface PlayerSummary {
  id: string | null;
  username: string;
  rating: number | null;
  isClaimed: boolean;
  isBot?: boolean;
  botLevel?: number;
}

export interface LiveGameState {
  gameId: string;
  seq: number;
  timeControl: TimeControl;
  category: TimeCategory;
  rated: boolean;
  opponentType: OpponentType;
  botLevel?: number | null;
  status: "active" | "completed" | "aborted";
  result?: GameResult;
  termination?: TerminationReason;
  white: PlayerSummary;
  black: PlayerSummary;
  yourColor: "white" | "black" | "spectator";
  fen: string;
  turn: "w" | "b";
  inCheck: boolean;
  whiteMs: number;
  blackMs: number;
  moves: MoveRecord[];
  drawOfferBy?: "white" | "black" | null;
  rematchOfferBy?: "white" | "black" | null;
  whiteConnected: boolean;
  blackConnected: boolean;
  spectatorCount: number;
  chat?: ChatMessage[];
}

export interface ChatMessage {
  id: number;
  senderId: string;
  senderUsername: string;
  text: string;
  createdAt: string;
}
```

---

## Changelog
- `v1.2 (2026-12-14)`: Added `friendships` table & `/api/v1/friends` REST API, `game_chat_messages` table & `game:chat` / `game:chat_message` WebSocket messages (max 280 chars).
- `v1.1 (2026-12-14)`: Added live game persistence & startup recovery, bot game persistence (`POST /api/v1/games/bot`, `opponent_type`, `bot_level`), Origin checks, Argon2id `spawn_blocking` + semaphore tuning, 6-month sliding guest sessions, rating integrity caps, abuse caps in `.env`, clock lag allowance (<=150ms), and dual-disconnect policy.
- `v1.0 (2026-12-14)`: Initial frozen contract by Lead Agent.
