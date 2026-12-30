use crate::{
    clock::{ClockMoveOutcome, GameClock, TimeControlSpec},
    config::Config,
    game::{
        chess_logic::{build_pgn_with_fen, GamePosition, INITIAL_FEN},
        types::{
            ActiveGameSummary, ChallengeSummary, ChatMessage, CompletedGameSummary,
            CreateChallengeRequest, GameDetail, LiveGameState, LobbySnapshot, MoveRecord,
            OnlinePlayerSummary, PlayerSummary, ServerWsMessage, WsErrorCode,
        },
    },
    models::{AppError, UserRow},
    rating::{apply_game_outcome, can_be_rated, rating_for_category},
};
use chrono::{Duration as ChronoDuration, Utc};
use rand::{rngs::OsRng, Rng};
use shakmaty::Color;
use sqlx::{FromRow, SqlitePool};
use std::{
    collections::{HashMap, HashSet},
    net::IpAddr,
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::sync::{mpsc, Mutex, RwLock};
use uuid::Uuid;

const DISCONNECT_GRACE_SECS: u64 = 45;

#[derive(Debug, FromRow)]
pub struct GameRow {
    pub id: String,
    pub white_id: Option<String>,
    pub black_id: Option<String>,
    pub opponent_type: String,
    pub bot_level: Option<i64>,
    pub time_control: String,
    pub category: String,
    pub rated: i64,
    pub status: String,
    pub result: Option<String>,
    pub termination: Option<String>,
    pub initial_fen: String,
    pub final_fen: String,
    pub pgn: String,
    pub moves_json: String,
    pub white_ms: i64,
    pub black_ms: i64,
    pub initial_white_ms: Option<i64>,
    pub initial_black_ms: Option<i64>,
    pub last_move_at: Option<String>,
    pub opening_eco: Option<String>,
    pub opening_name: Option<String>,
    pub white_rating_before: Option<i64>,
    pub black_rating_before: Option<i64>,
    pub white_rating_after: Option<i64>,
    pub black_rating_after: Option<i64>,
    pub is_shared: i64,
    pub is_public: i64,
    pub started_at: String,
    pub ended_at: Option<String>,
}

#[derive(Debug, FromRow)]
pub struct ChallengeRow {
    pub id: String,
    pub creator_id: String,
    pub time_control: String,
    pub category: String,
    pub rated: i64,
    pub color_pref: String,
    pub is_public: i64,
    pub status: String,
    pub game_id: Option<String>,
    pub target_user_id: Option<String>,
    pub initial_fen: Option<String>,
    pub white_time_ms: Option<i64>,
    pub black_time_ms: Option<i64>,
    pub odds_label: Option<String>,
    pub created_at: String,
    pub expires_at: String,
}

pub struct LiveGame {
    pub game_id: String,
    pub time_control: String,
    pub category: String,
    pub rated: bool,
    pub opponent_type: String,
    pub bot_level: Option<i64>,
    pub status: String,
    pub result: Option<String>,
    pub termination: Option<String>,
    pub white: PlayerSummary,
    pub black: PlayerSummary,
    pub white_id: Option<String>,
    pub black_id: Option<String>,
    pub white_rating_before: Option<i64>,
    pub black_rating_before: Option<i64>,
    pub white_rating_after: Option<i64>,
    pub black_rating_after: Option<i64>,
    pub initial_fen: String,
    pub position: GamePosition,
    pub clock: GameClock,
    pub initial_white_ms: i64,
    pub initial_black_ms: i64,
    pub is_shared: bool,
    pub is_public: bool,
    pub moves: Vec<MoveRecord>,
    pub pgn: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub draw_offer_by: Option<String>,
    pub takeback_offer_by: Option<String>,
    pub rematch_offer_by: Option<String>,
    pub rematch_game_id: Option<String>,
    pub white_conns: HashSet<u64>,
    pub black_conns: HashSet<u64>,
    pub spectator_conns: HashMap<u64, mpsc::Sender<ServerWsMessage>>,
    pub player_senders: HashMap<u64, (String, mpsc::Sender<ServerWsMessage>)>,
    pub dual_disconnect_deadline: Option<Instant>,
    pub ended_instant: Option<Instant>,
    pub chat: Vec<ChatMessage>,
}

impl LiveGame {
    pub fn to_live_state(&self, viewer_user_id: Option<&str>, now: Instant) -> LiveGameState {
        let your_color = match viewer_user_id {
            Some(uid) if self.white_id.as_deref() == Some(uid) => "white".to_string(),
            Some(uid) if self.black_id.as_deref() == Some(uid) => "black".to_string(),
            _ => "spectator".to_string(),
        };
        let is_spectator = your_color == "spectator";
        let (white_ms, black_ms) = if self.status == "active" {
            self.clock.snapshot(now)
        } else {
            (self.clock.white_ms, self.clock.black_ms)
        };
        LiveGameState {
            game_id: self.game_id.clone(),
            seq: self.moves.len(),
            time_control: self.time_control.clone(),
            category: self.category.clone(),
            rated: self.rated,
            opponent_type: self.opponent_type.clone(),
            bot_level: self.bot_level,
            status: self.status.clone(),
            result: self.result.clone(),
            termination: self.termination.clone(),
            white: self.white.clone(),
            black: self.black.clone(),
            your_color,
            initial_fen: self.initial_fen.clone(),
            fen: self.position.fen(),
            turn: self.position.turn_str(),
            in_check: self.position.in_check(),
            white_ms,
            black_ms,
            moves: self.moves.clone(),
            draw_offer_by: self.draw_offer_by.clone(),
            takeback_offer_by: self.takeback_offer_by.clone(),
            rematch_offer_by: self.rematch_offer_by.clone(),
            white_connected: !self.white_conns.is_empty(),
            black_connected: !self.black_conns.is_empty(),
            spectator_count: self.spectator_conns.len(),
            chat: if is_spectator {
                None
            } else {
                Some(self.chat.clone())
            },
        }
    }

    pub fn broadcast(&self, msg: &ServerWsMessage) {
        for (_, tx) in self.player_senders.values() {
            let _ = tx.try_send(msg.clone());
        }
        for tx in self.spectator_conns.values() {
            let _ = tx.try_send(msg.clone());
        }
    }

    pub fn broadcast_to_players(&self, msg: &ServerWsMessage) {
        for (_, tx) in self.player_senders.values() {
            let _ = tx.try_send(msg.clone());
        }
    }

    pub fn broadcast_to_color(&self, target_color: &str, msg: &ServerWsMessage) {
        for (color, tx) in self.player_senders.values() {
            if color == target_color {
                let _ = tx.try_send(msg.clone());
            }
        }
    }

    pub fn player_color(&self, user_id: &str) -> Option<&'static str> {
        if self.white_id.as_deref() == Some(user_id) {
            Some("white")
        } else if self.black_id.as_deref() == Some(user_id) {
            Some("black")
        } else {
            None
        }
    }
}

#[derive(Clone)]
pub struct RealtimeState {
    pub config: Config,
    pub pool: SqlitePool,
    pub games: Arc<RwLock<HashMap<String, Arc<Mutex<LiveGame>>>>>,
    pub bot_matches: Arc<RwLock<HashMap<String, crate::game::types::BotMatchLiveState>>>,
    pub lobby_subs: Arc<RwLock<HashMap<u64, mpsc::Sender<ServerWsMessage>>>>,
    pub online_users: Arc<RwLock<HashMap<String, usize>>>,
    pub user_senders: Arc<RwLock<HashMap<String, HashMap<u64, mpsc::Sender<ServerWsMessage>>>>>,
    pub ws_total: Arc<AtomicUsize>,
    pub ws_per_ip: Arc<Mutex<HashMap<IpAddr, usize>>>,
    pub next_conn_id: Arc<AtomicU64>,
    pub ticker_started: Arc<AtomicBool>,
}

impl RealtimeState {
    pub fn new(config: Config, pool: SqlitePool) -> Self {
        Self {
            config,
            pool,
            games: Arc::new(RwLock::new(HashMap::new())),
            bot_matches: Arc::new(RwLock::new(HashMap::new())),
            lobby_subs: Arc::new(RwLock::new(HashMap::new())),
            online_users: Arc::new(RwLock::new(HashMap::new())),
            user_senders: Arc::new(RwLock::new(HashMap::new())),
            ws_total: Arc::new(AtomicUsize::new(0)),
            ws_per_ip: Arc::new(Mutex::new(HashMap::new())),
            next_conn_id: Arc::new(AtomicU64::new(1)),
            ticker_started: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn next_connection_id(&self) -> u64 {
        self.next_conn_id.fetch_add(1, Ordering::Relaxed)
    }

    pub async fn restore_active_games(&self) -> Result<usize, AppError> {
        let rows: Vec<GameRow> = sqlx::query_as("SELECT * FROM games WHERE status = 'active'")
            .fetch_all(&self.pool)
            .await?;

        let boot_now = Instant::now();
        let mut restored = 0usize;

        for row in rows {
            let Some(spec) = TimeControlSpec::parse(&row.time_control) else {
                tracing::warn!(game_id = %row.id, tc = %row.time_control, "skipping active game with unknown time control");
                continue;
            };
            let moves: Vec<MoveRecord> =
                serde_json::from_str(&row.moves_json).unwrap_or_default();
            let position = match GamePosition::from_fen_and_moves(&row.initial_fen, &moves) {
                Ok(p) => p,
                Err(err) => {
                    tracing::warn!(game_id = %row.id, error = %err, "failed to replay moves during recovery");
                    continue;
                }
            };

            let white = match &row.white_id {
                Some(wid) => load_player_summary(&self.pool, wid, &row.category).await?,
                None => PlayerSummary::bot(row.bot_level.unwrap_or(1)),
            };
            let black = match &row.black_id {
                Some(bid) => load_player_summary(&self.pool, bid, &row.category).await?,
                None => PlayerSummary::bot(row.bot_level.unwrap_or(1)),
            };

            let default_ms = if spec.is_unlimited { 0 } else { spec.base_ms };
            let initial_white_ms = if spec.is_unlimited {
                0
            } else {
                row.initial_white_ms.unwrap_or(default_ms).max(0)
            };
            let initial_black_ms = if spec.is_unlimited {
                0
            } else {
                row.initial_black_ms.unwrap_or(default_ms).max(0)
            };

            let clock = GameClock::restore(
                spec,
                row.white_ms,
                row.black_ms,
                position.turn(),
                moves.len(),
                boot_now,
            );

            let chat = load_recent_chat_messages(&self.pool, &row.id).await?;

            let live = LiveGame {
                game_id: row.id.clone(),
                time_control: row.time_control,
                category: row.category,
                rated: row.rated != 0,
                opponent_type: row.opponent_type,
                bot_level: row.bot_level,
                status: row.status,
                result: row.result,
                termination: row.termination,
                white,
                black,
                white_id: row.white_id,
                black_id: row.black_id,
                white_rating_before: row.white_rating_before,
                black_rating_before: row.black_rating_before,
                white_rating_after: row.white_rating_after,
                black_rating_after: row.black_rating_after,
                initial_fen: row.initial_fen,
                position,
                clock,
                initial_white_ms,
                initial_black_ms,
                is_shared: row.is_shared != 0,
                is_public: row.is_public != 0,
                moves,
                pgn: row.pgn,
                started_at: row.started_at,
                ended_at: row.ended_at,
                draw_offer_by: None,
                takeback_offer_by: None,
                rematch_offer_by: None,
                rematch_game_id: None,
                white_conns: HashSet::new(),
                black_conns: HashSet::new(),
                spectator_conns: HashMap::new(),
                player_senders: HashMap::new(),
                dual_disconnect_deadline: Some(
                    boot_now + Duration::from_secs(DISCONNECT_GRACE_SECS),
                ),
                ended_instant: None,
                chat,
            };

            self.games
                .write()
                .await
                .insert(row.id, Arc::new(Mutex::new(live)));
            restored += 1;
        }

        self.spawn_background_ticker();
        tracing::info!(restored, "restored active games from SQLite");
        Ok(restored)
    }

    pub fn spawn_background_ticker(&self) {
        if self.ticker_started.swap(true, Ordering::SeqCst) {
            return;
        }
        let state = self.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(500));
            let mut tick_count: u64 = 0;
            loop {
                interval.tick().await;
                state.tick_active_games().await;
                tick_count = tick_count.wrapping_add(1);
                if tick_count % 60 == 0 {
                    state.prune_stale_state().await;
                }
            }
        });
    }

    async fn tick_active_games(&self) {
        let game_arcs: Vec<(String, Arc<Mutex<LiveGame>>)> = {
            let map = self.games.read().await;
            map.iter().map(|(k, v)| (k.clone(), v.clone())).collect()
        };

        let now = Instant::now();
        let mut evict_ids = Vec::new();
        for (game_id, game_arc) in game_arcs {
            let mut g = game_arc.lock().await;
            if g.status != "active" {
                let no_conns = g.white_conns.is_empty()
                    && g.black_conns.is_empty()
                    && g.spectator_conns.is_empty();
                let expired = g.ended_instant.is_some_and(|t| {
                    let age = now.saturating_duration_since(t);
                    (no_conns && age > Duration::from_secs(600))
                        || age > Duration::from_secs(3600)
                });
                if expired {
                    evict_ids.push(game_id);
                }
                continue;
            }

            let end_info = if let Some(loser) = g.clock.check_timeout(now) {
                let winner_color = match loser {
                    Color::White => Color::Black,
                    Color::Black => Color::White,
                };
                if g.position.has_insufficient_material_for(winner_color) {
                    Some((
                        "completed".to_string(),
                        "1/2-1/2".to_string(),
                        "insufficient_material".to_string(),
                        g.rated,
                    ))
                } else {
                    let result = match winner_color {
                        Color::White => "1-0",
                        Color::Black => "0-1",
                    };
                    Some((
                        "completed".to_string(),
                        result.to_string(),
                        "timeout".to_string(),
                        g.rated,
                    ))
                }
            } else if let Some(deadline) = g.dual_disconnect_deadline {
                if now >= deadline && g.white_conns.is_empty() && g.black_conns.is_empty() {
                    if g.moves.len() < 2 {
                        Some((
                            "aborted".to_string(),
                            "*".to_string(),
                            "aborted".to_string(),
                            false,
                        ))
                    } else {
                        Some((
                            "completed".to_string(),
                            "1/2-1/2".to_string(),
                            "abandoned".to_string(),
                            false,
                        ))
                    }
                } else {
                    None
                }
            } else {
                None
            };

            if let Some((status, result, termination, apply_rated)) = end_info {
                if let Err(err) = self
                    .finalize_game_locked(&mut g, &status, &result, &termination, apply_rated)
                    .await
                {
                    tracing::error!(error = %err, "failed to finalize game on background tick");
                }
            }
        }

        if !evict_ids.is_empty() {
            let mut map = self.games.write().await;
            for id in evict_ids {
                let should_remove = map
                    .get(&id)
                    .is_some_and(|arc| arc.try_lock().is_ok_and(|g| g.status != "active"));
                if should_remove {
                    map.remove(&id);
                }
            }
        }
    }

    async fn prune_stale_state(&self) {
        let now_ms = Utc::now().timestamp_millis();
        {
            let mut bot_matches = self.bot_matches.write().await;
            bot_matches.retain(|_, v| {
                let age_ms = now_ms.saturating_sub(v.updated_at_ms);
                if v.status == "completed" {
                    age_ms < 600_000
                } else {
                    age_ms < 7_200_000
                }
            });
        }

        // Delete unclaimed guest accounts older than 7 days that never played or interacted (max once/hour)
        static LAST_GUEST_PRUNE_MS: std::sync::atomic::AtomicI64 =
            std::sync::atomic::AtomicI64::new(0);
        let last = LAST_GUEST_PRUNE_MS.load(Ordering::Relaxed);
        if now_ms.saturating_sub(last) >= 3_600_000
            && LAST_GUEST_PRUNE_MS
                .compare_exchange(last, now_ms, Ordering::SeqCst, Ordering::Relaxed)
                .is_ok()
        {
            let cutoff = (Utc::now() - chrono::Duration::days(7)).to_rfc3339();
            let _ = sqlx::query(
                "DELETE FROM users
                 WHERE is_claimed = 0
                   AND games_played = 0
                   AND last_seen_at < ?
                   AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = users.id AND s.expires_at > ?)
                   AND NOT EXISTS (SELECT 1 FROM games g WHERE g.white_id = users.id OR g.black_id = users.id)
                   AND NOT EXISTS (SELECT 1 FROM tournament_participants tp WHERE tp.user_id = users.id)
                   AND NOT EXISTS (SELECT 1 FROM friendships f WHERE f.requester_id = users.id OR f.addressee_id = users.id)
                   AND NOT EXISTS (SELECT 1 FROM feedback_items fb WHERE fb.user_id = users.id)",
            )
            .bind(&cutoff)
            .bind(&Utc::now().to_rfc3339())
            .execute(&self.pool)
            .await;
        }
    }

    pub async fn broadcast_lobby(&self, msg: &ServerWsMessage) {
        let subs = self.lobby_subs.read().await;
        for tx in subs.values() {
            let _ = tx.try_send(msg.clone());
        }
    }

    pub async fn online_count(&self) -> usize {
        self.online_users.read().await.len()
    }

    async fn active_game_map(&self) -> HashMap<String, String> {
        let arcs: Vec<(String, Arc<Mutex<LiveGame>>)> = {
            let games = self.games.read().await;
            games.iter().map(|(k, v)| (k.clone(), v.clone())).collect()
        };
        let mut map = HashMap::new();
        for (game_id, g_arc) in arcs {
            let g = g_arc.lock().await;
            if g.status == "active" {
                if let Some(ref wid) = g.white_id {
                    map.insert(wid.clone(), game_id.clone());
                }
                if let Some(ref bid) = g.black_id {
                    map.insert(bid.clone(), game_id.clone());
                }
            }
        }
        map
    }

    pub async fn online_players(&self) -> Result<Vec<OnlinePlayerSummary>, AppError> {
        let ids: Vec<String> = self.online_users.read().await.keys().cloned().collect();
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let live_map = self.active_game_map().await;
        let mut out = Vec::new();
        for chunk in ids.chunks(100) {
            let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            let sql = format!(
                "SELECT * FROM users WHERE id IN ({placeholders}) ORDER BY rating_blitz DESC, username ASC"
            );
            let mut q = sqlx::query_as::<_, UserRow>(&sql);
            for id in chunk {
                q = q.bind(id);
            }
            let rows = q.fetch_all(&self.pool).await?;
            for u in rows {
                let live_game_id = live_map.get(&u.id).cloned();
                out.push(OnlinePlayerSummary {
                    id: u.id,
                    username: u.username,
                    is_guest: u.is_claimed == 0,
                    bullet_rating: u.rating_bullet,
                    blitz_rating: u.rating_blitz,
                    rapid_rating: u.rating_rapid,
                    games_played: u.games_played,
                    online: true,
                    live_game_id,
                });
            }
        }
        out.sort_by(|a, b| {
            b.live_game_id
                .is_some()
                .cmp(&a.live_game_id.is_some())
                .then_with(|| b.blitz_rating.cmp(&a.blitz_rating))
                .then_with(|| a.username.cmp(&b.username))
        });
        Ok(out)
    }

    pub async fn search_players(&self, query: &str) -> Result<Vec<OnlinePlayerSummary>, AppError> {
        let q = query.trim();
        if q.is_empty() {
            return self.online_players().await;
        }
        let escaped = q
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let pattern = format!("%{escaped}%");
        let rows: Vec<UserRow> = sqlx::query_as(
            "SELECT * FROM users WHERE username LIKE ? ESCAPE '\\' ORDER BY games_played DESC, rating_blitz DESC LIMIT 100",
        )
        .bind(&pattern)
        .fetch_all(&self.pool)
        .await?;

        let online_set: HashSet<String> = self.online_users.read().await.keys().cloned().collect();
        let live_map = self.active_game_map().await;

        let mut out: Vec<OnlinePlayerSummary> = rows
            .into_iter()
            .map(|u| {
                let online = online_set.contains(&u.id);
                let live_game_id = live_map.get(&u.id).cloned();
                OnlinePlayerSummary {
                    id: u.id,
                    username: u.username,
                    is_guest: u.is_claimed == 0,
                    bullet_rating: u.rating_bullet,
                    blitz_rating: u.rating_blitz,
                    rapid_rating: u.rating_rapid,
                    games_played: u.games_played,
                    online,
                    live_game_id,
                }
            })
            .collect();

        out.sort_by(|a, b| {
            b.online
                .cmp(&a.online)
                .then_with(|| b.live_game_id.is_some().cmp(&a.live_game_id.is_some()))
                .then_with(|| b.games_played.cmp(&a.games_played))
        });
        out.truncate(30);
        Ok(out)
    }

    pub async fn send_to_user(&self, user_id: &str, msg: &ServerWsMessage) {
        let senders: Vec<mpsc::Sender<ServerWsMessage>> = {
            let map = self.user_senders.read().await;
            map.get(user_id)
                .map(|conns| conns.values().cloned().collect())
                .unwrap_or_default()
        };
        for tx in senders {
            let _ = tx.try_send(msg.clone());
        }
    }

    pub async fn register_ws_user(
        &self,
        user_id: &str,
        conn_id: u64,
        tx: mpsc::Sender<ServerWsMessage>,
    ) {
        {
            let mut senders = self.user_senders.write().await;
            senders
                .entry(user_id.to_string())
                .or_default()
                .insert(conn_id, tx);
        }
        let count_if_changed = {
            let mut online = self.online_users.write().await;
            let prev_len = online.len();
            let entry = online.entry(user_id.to_string()).or_insert(0);
            *entry += 1;
            let new_len = online.len();
            (new_len != prev_len).then_some(new_len)
        };
        if let Some(count_after) = count_if_changed {
            self.broadcast_lobby(&ServerWsMessage::LobbyOnlineCount {
                online_count: count_after,
            })
            .await;
        }
    }

    pub async fn unregister_ws_user(&self, user_id: &str, conn_id: u64) {
        {
            let mut senders = self.user_senders.write().await;
            if let Some(conns) = senders.get_mut(user_id) {
                conns.remove(&conn_id);
                if conns.is_empty() {
                    senders.remove(user_id);
                }
            }
        }
        let count_if_changed = {
            let mut online = self.online_users.write().await;
            let prev_len = online.len();
            if let Some(entry) = online.get_mut(user_id) {
                *entry = entry.saturating_sub(1);
                if *entry == 0 {
                    online.remove(user_id);
                }
            }
            let new_len = online.len();
            (new_len != prev_len).then_some(new_len)
        };
        if let Some(count_after) = count_if_changed {
            self.broadcast_lobby(&ServerWsMessage::LobbyOnlineCount {
                online_count: count_after,
            })
            .await;
        }
    }

    pub async fn lobby_snapshot(&self) -> Result<LobbySnapshot, AppError> {
        let now_str = Utc::now().to_rfc3339();
        let challenge_rows: Vec<ChallengeRow> = sqlx::query_as(
            "SELECT * FROM challenges
             WHERE status = 'open' AND is_public = 1 AND expires_at > ?
             ORDER BY created_at DESC LIMIT 50",
        )
        .bind(&now_str)
        .fetch_all(&self.pool)
        .await?;

        let mut open_challenges = Vec::with_capacity(challenge_rows.len());
        for row in challenge_rows {
            if let Ok(summary) = self.challenge_summary_from_row(row).await {
                open_challenges.push(summary);
            }
        }

        let game_arcs: Vec<Arc<Mutex<LiveGame>>> = {
            let map = self.games.read().await;
            map.values().cloned().collect()
        };

        let mut active_games = Vec::new();
        for arc in game_arcs {
            let g = arc.lock().await;
            if g.status == "active" && g.opponent_type != "bot" && g.is_public {
                active_games.push(ActiveGameSummary {
                    game_id: g.game_id.clone(),
                    time_control: g.time_control.clone(),
                    category: g.category.clone(),
                    rated: g.rated,
                    white: g.white.clone(),
                    black: g.black.clone(),
                    move_count: g.moves.len(),
                    spectator_count: g.spectator_conns.len(),
                    started_at: g.started_at.clone(),
                });
            }
        }

        let recent_rows: Vec<GameRow> = sqlx::query_as(
            "SELECT * FROM games
             WHERE status IN ('completed', 'aborted')
               AND (is_public = 1 OR is_shared = 1)
             ORDER BY COALESCE(ended_at, started_at) DESC LIMIT 20",
        )
        .fetch_all(&self.pool)
        .await?;

        let mut recent_games = Vec::with_capacity(recent_rows.len());
        for row in recent_rows {
            let mut summary = self.completed_summary_from_row(row).await?;
            if summary.opponent_type == "bot" && !summary.is_shared {
                summary.anonymize_bot_player();
            }
            recent_games.push(summary);
        }

        Ok(LobbySnapshot {
            online_count: self.online_count().await,
            open_challenges,
            active_games,
            recent_games,
        })
    }

    pub async fn my_active_games(&self, user_id: &str) -> Vec<ActiveGameSummary> {
        let games = self.games.read().await;
        let mut active = Vec::new();
        for arc in games.values() {
            let g = arc.lock().await;
            if g.status == "active"
                && g.opponent_type != "bot"
                && (g.white_id.as_deref() == Some(user_id) || g.black_id.as_deref() == Some(user_id))
            {
                active.push(ActiveGameSummary {
                    game_id: g.game_id.clone(),
                    time_control: g.time_control.clone(),
                    category: g.category.clone(),
                    rated: g.rated,
                    white: g.white.clone(),
                    black: g.black.clone(),
                    move_count: g.moves.len(),
                    spectator_count: g.spectator_conns.len(),
                    started_at: g.started_at.clone(),
                });
            }
        }
        active.sort_by(|a, b| b.started_at.cmp(&a.started_at));
        active
    }

    pub async fn challenge_summary_from_row(
        &self,
        row: ChallengeRow,
    ) -> Result<ChallengeSummary, AppError> {
        let creator = load_player_summary(&self.pool, &row.creator_id, &row.category).await?;
        let target_username = if let Some(ref tid) = row.target_user_id {
            sqlx::query_scalar::<_, String>("SELECT username FROM users WHERE id = ?")
                .bind(tid)
                .fetch_optional(&self.pool)
                .await?
        } else {
            None
        };
        Ok(ChallengeSummary {
            id: row.id,
            creator,
            time_control: row.time_control,
            category: row.category,
            rated: row.rated != 0,
            color_pref: row.color_pref,
            is_public: row.is_public != 0,
            status: row.status,
            game_id: row.game_id,
            target_username,
            initial_fen: row.initial_fen,
            white_time_ms: row.white_time_ms,
            black_time_ms: row.black_time_ms,
            odds_label: row.odds_label,
            created_at: row.created_at,
            expires_at: row.expires_at,
        })
    }

    pub async fn completed_summary_from_row(
        &self,
        row: GameRow,
    ) -> Result<CompletedGameSummary, AppError> {
        let white = match &row.white_id {
            Some(id) => load_player_summary(&self.pool, id, &row.category).await?,
            None => PlayerSummary::bot(row.bot_level.unwrap_or(1)),
        };
        let black = match &row.black_id {
            Some(id) => load_player_summary(&self.pool, id, &row.category).await?,
            None => PlayerSummary::bot(row.bot_level.unwrap_or(1)),
        };
        let moves: Vec<MoveRecord> = serde_json::from_str(&row.moves_json).unwrap_or_default();
        Ok(CompletedGameSummary {
            game_id: row.id,
            time_control: row.time_control,
            category: row.category,
            rated: row.rated != 0,
            opponent_type: row.opponent_type,
            bot_level: row.bot_level,
            status: row.status,
            result: row.result.unwrap_or_else(|| "*".to_string()),
            termination: row.termination,
            white,
            black,
            move_count: moves.len(),
            is_shared: row.is_shared != 0,
            started_at: row.started_at,
            ended_at: row.ended_at,
        })
    }

    pub async fn create_challenge(
        &self,
        creator: &UserRow,
        req: CreateChallengeRequest,
    ) -> Result<ChallengeSummary, AppError> {
        let spec = TimeControlSpec::parse(&req.time_control).ok_or_else(|| {
            AppError::bad_request("INVALID_TIME_CONTROL", "Unsupported time control")
        })?;
        if !matches!(req.color_pref.as_str(), "white" | "black" | "random") {
            return Err(AppError::bad_request(
                "INVALID_COLOR_PREF",
                "colorPref must be 'white', 'black', or 'random'",
            ));
        }

        let now = Utc::now();
        let now_str = now.to_rfc3339();
        let open_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM challenges WHERE creator_id = ? AND status = 'open' AND expires_at > ?",
        )
        .bind(&creator.id)
        .bind(&now_str)
        .fetch_one(&self.pool)
        .await?;

        if open_count as usize >= self.config.max_open_challenges_per_user {
            return Err(AppError::conflict(
                "CAPACITY_REACHED",
                "Maximum open challenges per user reached",
            ));
        }

        let target_user: Option<UserRow> = if let Some(ref uname) = req.target_username {
            let trimmed = uname.trim();
            if trimmed.is_empty() {
                None
            } else {
                let found: Option<UserRow> = sqlx::query_as(
                    "SELECT * FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1",
                )
                .bind(trimmed)
                .fetch_optional(&self.pool)
                .await?;
                let target = found.ok_or_else(|| {
                    AppError::not_found("NOT_FOUND", "Target player not found")
                })?;
                if target.id == creator.id {
                    return Err(AppError::bad_request(
                        "CANNOT_CHALLENGE_SELF",
                        "You cannot challenge yourself",
                    ));
                }
                Some(target)
            }
        } else {
            None
        };

        let custom_fen = match req
            .initial_fen
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != INITIAL_FEN)
        {
            Some(fen) => {
                let gp = GamePosition::from_fen(fen)
                    .map_err(|msg| AppError::bad_request("INVALID_FEN", msg))?;
                let canonical = gp.fen();
                if canonical == INITIAL_FEN {
                    None
                } else {
                    Some(canonical)
                }
            }
            None => None,
        };

        let validate_ms = |val: Option<i64>| -> Result<Option<i64>, AppError> {
            match val {
                None => Ok(None),
                Some(ms) if (15_000..=3_600_000).contains(&ms) => Ok(Some(ms)),
                _ => Err(AppError::bad_request(
                    "INVALID_TIME_ODDS",
                    "Custom time must be between 15 seconds and 60 minutes",
                )),
            }
        };
        let white_time_ms = if spec.is_unlimited {
            None
        } else {
            validate_ms(req.white_time_ms)?
        };
        let black_time_ms = if spec.is_unlimited {
            None
        } else {
            validate_ms(req.black_time_ms)?
        };
        let odds_label = req
            .odds_label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(64).collect::<String>());
        let has_odds =
            custom_fen.is_some() || white_time_ms.is_some() || black_time_ms.is_some();

        let is_public = if target_user.is_some() {
            false
        } else {
            req.is_public
        };
        let rated = req.rated && !spec.is_unlimited && !has_odds;
        let id = Uuid::new_v4().to_string();
        let expires_at = (now + ChronoDuration::hours(24)).to_rfc3339();
        let target_user_id = target_user.as_ref().map(|u| u.id.clone());
        let target_username = target_user.as_ref().map(|u| u.username.clone());

        sqlx::query(
            "INSERT INTO challenges (id, creator_id, time_control, category, rated, color_pref, is_public, status, game_id, target_user_id, initial_fen, white_time_ms, black_time_ms, odds_label, created_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'open', NULL, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(&creator.id)
        .bind(spec.name)
        .bind(spec.category)
        .bind(if rated { 1_i64 } else { 0_i64 })
        .bind(&req.color_pref)
        .bind(if is_public { 1_i64 } else { 0_i64 })
        .bind(&target_user_id)
        .bind(&custom_fen)
        .bind(white_time_ms)
        .bind(black_time_ms)
        .bind(&odds_label)
        .bind(&now_str)
        .bind(&expires_at)
        .execute(&self.pool)
        .await?;

        let summary = ChallengeSummary {
            id,
            creator: PlayerSummary::from_user(creator, spec.category),
            time_control: spec.name.to_string(),
            category: spec.category.to_string(),
            rated,
            color_pref: req.color_pref,
            is_public,
            status: "open".to_string(),
            game_id: None,
            target_username,
            initial_fen: custom_fen,
            white_time_ms,
            black_time_ms,
            odds_label,
            created_at: now_str,
            expires_at,
        };

        if let Some(ref tid) = target_user_id {
            self.send_to_user(
                tid,
                &ServerWsMessage::LobbyDirectChallenge {
                    challenge: summary.clone(),
                },
            )
            .await;
        } else if summary.is_public {
            self.broadcast_lobby(&ServerWsMessage::LobbyChallengeCreated {
                challenge: summary.clone(),
            })
            .await;
        }

        Ok(summary)
    }

    pub async fn accept_challenge(
        &self,
        challenge_id: &str,
        acceptor: &UserRow,
    ) -> Result<String, AppError> {
        let row: Option<ChallengeRow> = sqlx::query_as("SELECT * FROM challenges WHERE id = ?")
            .bind(challenge_id)
            .fetch_optional(&self.pool)
            .await?;

        let row = row.ok_or_else(|| AppError::not_found("NOT_FOUND", "Challenge not found"))?;
        if row.status != "open" {
            return Err(AppError::conflict(
                "CHALLENGE_NOT_OPEN",
                "Challenge is no longer open",
            ));
        }
        if row.creator_id == acceptor.id {
            return Err(AppError::bad_request(
                "CANNOT_ACCEPT_OWN_CHALLENGE",
                "You cannot accept your own challenge",
            ));
        }
        if let Some(ref target_uid) = row.target_user_id {
            if target_uid != &acceptor.id {
                return Err(AppError::forbidden(
                    "FORBIDDEN",
                    "This direct challenge is for another player",
                ));
            }
        }
        let now_str = Utc::now().to_rfc3339();
        if row.expires_at <= now_str {
            let _ = sqlx::query(
                "UPDATE challenges SET status = 'expired' WHERE id = ? AND status = 'open'",
            )
            .bind(challenge_id)
            .execute(&self.pool)
            .await;
            return Err(AppError::conflict(
                "CHALLENGE_EXPIRED",
                "Challenge has expired",
            ));
        }

        // Check active game caps
        self.check_active_game_caps(&row.creator_id, &acceptor.id)
            .await?;

        // Atomically claim the challenge so concurrent acceptances cannot spawn two games
        let claimed = sqlx::query(
            "UPDATE challenges SET status = 'accepted' WHERE id = ? AND status = 'open' AND expires_at > ?",
        )
        .bind(challenge_id)
        .bind(&now_str)
        .execute(&self.pool)
        .await?;
        if claimed.rows_affected() == 0 {
            return Err(AppError::conflict(
                "CHALLENGE_NOT_OPEN",
                "Challenge is no longer open",
            ));
        }

        let creator: UserRow = match sqlx::query_as("SELECT * FROM users WHERE id = ?")
            .bind(&row.creator_id)
            .fetch_one(&self.pool)
            .await
        {
            Ok(u) => u,
            Err(err) => {
                let _ = sqlx::query(
                    "UPDATE challenges SET status = 'open' WHERE id = ? AND status = 'accepted' AND game_id IS NULL",
                )
                .bind(challenge_id)
                .execute(&self.pool)
                .await;
                return Err(err.into());
            }
        };

        let creator_is_white = match row.color_pref.as_str() {
            "white" => true,
            "black" => false,
            _ => OsRng.gen_bool(0.5),
        };

        let (white_user, black_user) = if creator_is_white {
            (creator, acceptor.clone())
        } else {
            (acceptor.clone(), creator)
        };

        let spec = TimeControlSpec::parse(&row.time_control).ok_or_else(|| {
            AppError::Internal("Invalid time control in challenge".to_string())
        })?;

        let has_odds = row.initial_fen.is_some()
            || row.white_time_ms.is_some()
            || row.black_time_ms.is_some();
        let mut rated = row.rated != 0 && !spec.is_unlimited && !has_odds;
        if rated {
            rated = can_be_rated(
                &self.pool,
                &self.config,
                &white_user.id,
                &black_user.id,
                spec.category,
            )
            .await?;
        }

        let game_id = match self
            .create_live_game_with_options(
                &white_user,
                &black_user,
                spec,
                rated,
                row.initial_fen.as_deref(),
                row.white_time_ms,
                row.black_time_ms,
                row.is_public != 0,
            )
            .await
        {
            Ok(id) => id,
            Err(err) => {
                let _ = sqlx::query(
                    "UPDATE challenges SET status = 'open' WHERE id = ? AND status = 'accepted' AND game_id IS NULL",
                )
                .bind(challenge_id)
                .execute(&self.pool)
                .await;
                return Err(err);
            }
        };

        sqlx::query("UPDATE challenges SET status = 'accepted', game_id = ? WHERE id = ?")
            .bind(&game_id)
            .bind(challenge_id)
            .execute(&self.pool)
            .await?;

        let accepted_msg = ServerWsMessage::LobbyChallengeAccepted {
            challenge_id: challenge_id.to_string(),
            game_id: game_id.clone(),
            creator_id: Some(row.creator_id.clone()),
        };
        self.send_to_user(&row.creator_id, &accepted_msg).await;
        if let Some(ref tid) = row.target_user_id {
            self.send_to_user(
                tid,
                &ServerWsMessage::LobbyChallengeRemoved {
                    challenge_id: challenge_id.to_string(),
                },
            )
            .await;
        }
        if row.is_public != 0 {
            self.broadcast_lobby(&ServerWsMessage::LobbyChallengeRemoved {
                challenge_id: challenge_id.to_string(),
            })
            .await;
        }

        Ok(game_id)
    }

    async fn check_active_game_caps(&self, user_a: &str, user_b: &str) -> Result<(), AppError> {
        let map = self.games.read().await;
        let mut total_active = 0usize;
        let mut a_active = 0usize;
        let mut b_active = 0usize;

        for arc in map.values() {
            let g = arc.lock().await;
            if g.status == "active" {
                total_active += 1;
                if g.white_id.as_deref() == Some(user_a) || g.black_id.as_deref() == Some(user_a) {
                    a_active += 1;
                }
                if g.white_id.as_deref() == Some(user_b) || g.black_id.as_deref() == Some(user_b) {
                    b_active += 1;
                }
            }
        }

        if total_active >= self.config.max_active_games_total {
            return Err(AppError::conflict(
                "CAPACITY_REACHED",
                "Server active game capacity reached",
            ));
        }
        if a_active >= self.config.max_active_games_per_user
            || b_active >= self.config.max_active_games_per_user
        {
            return Err(AppError::conflict(
                "CAPACITY_REACHED",
                "Maximum active games per user reached",
            ));
        }
        Ok(())
    }

    pub async fn create_live_game(
        &self,
        white_user: &UserRow,
        black_user: &UserRow,
        spec: TimeControlSpec,
        rated: bool,
    ) -> Result<String, AppError> {
        self.create_live_game_with_options(white_user, black_user, spec, rated, None, None, None, true)
            .await
    }

    pub async fn create_live_game_with_options(
        &self,
        white_user: &UserRow,
        black_user: &UserRow,
        spec: TimeControlSpec,
        rated: bool,
        custom_initial_fen: Option<&str>,
        custom_white_ms: Option<i64>,
        custom_black_ms: Option<i64>,
        is_public: bool,
    ) -> Result<String, AppError> {
        let requested_fen = custom_initial_fen
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(INITIAL_FEN);
        let position = if requested_fen == INITIAL_FEN {
            GamePosition::new()
        } else {
            GamePosition::from_fen(requested_fen)
                .map_err(|msg| AppError::bad_request("INVALID_FEN", msg))?
        };
        let initial_fen = position.fen();
        let white_ms = if spec.is_unlimited {
            0
        } else {
            custom_white_ms.unwrap_or(spec.base_ms).max(1)
        };
        let black_ms = if spec.is_unlimited {
            0
        } else {
            custom_black_ms.unwrap_or(spec.base_ms).max(1)
        };
        let has_odds = initial_fen != INITIAL_FEN
            || (!spec.is_unlimited && (white_ms != spec.base_ms || black_ms != spec.base_ms));
        let rated = rated && !spec.is_unlimited && !has_odds;
        let clock = GameClock::new_with_times(spec, white_ms, black_ms, position.turn());

        let game_id = Uuid::new_v4().to_string();
        let now_str = Utc::now().to_rfc3339();
        let w_rating = rating_for_category(white_user, spec.category);
        let b_rating = rating_for_category(black_user, spec.category);
        let pgn = build_pgn_with_fen(
            &white_user.username,
            &black_user.username,
            &now_str,
            spec.name,
            "*",
            &initial_fen,
            &[],
        );
        let final_fen = position.fen();

        sqlx::query(
            "INSERT INTO games (
                id, white_id, black_id, opponent_type, bot_level, time_control, category, rated,
                status, result, termination, initial_fen, final_fen, pgn, moves_json,
                white_ms, black_ms, initial_white_ms, initial_black_ms, last_move_at, white_rating_before, black_rating_before, is_public, started_at
             ) VALUES (?, ?, ?, 'human', NULL, ?, ?, ?, 'active', '*', NULL, ?, ?, ?, '[]', ?, ?, ?, ?, NULL, ?, ?, ?, ?)",
        )
        .bind(&game_id)
        .bind(&white_user.id)
        .bind(&black_user.id)
        .bind(spec.name)
        .bind(spec.category)
        .bind(if rated { 1_i64 } else { 0_i64 })
        .bind(&initial_fen)
        .bind(&final_fen)
        .bind(&pgn)
        .bind(white_ms)
        .bind(black_ms)
        .bind(white_ms)
        .bind(black_ms)
        .bind(w_rating)
        .bind(b_rating)
        .bind(if is_public { 1_i64 } else { 0_i64 })
        .bind(&now_str)
        .execute(&self.pool)
        .await?;

        let live = LiveGame {
            game_id: game_id.clone(),
            time_control: spec.name.to_string(),
            category: spec.category.to_string(),
            rated,
            opponent_type: "human".to_string(),
            bot_level: None,
            status: "active".to_string(),
            result: None,
            termination: None,
            white: PlayerSummary::from_user(white_user, spec.category),
            black: PlayerSummary::from_user(black_user, spec.category),
            white_id: Some(white_user.id.clone()),
            black_id: Some(black_user.id.clone()),
            white_rating_before: Some(w_rating),
            black_rating_before: Some(b_rating),
            white_rating_after: None,
            black_rating_after: None,
            initial_fen,
            position,
            clock,
            initial_white_ms: white_ms,
            initial_black_ms: black_ms,
            is_shared: false,
            is_public,
            moves: Vec::new(),
            pgn,
            started_at: now_str,
            ended_at: None,
            draw_offer_by: None,
            takeback_offer_by: None,
            rematch_offer_by: None,
            rematch_game_id: None,
            white_conns: HashSet::new(),
            black_conns: HashSet::new(),
            spectator_conns: HashMap::new(),
            player_senders: HashMap::new(),
            dual_disconnect_deadline: Some(Instant::now() + Duration::from_secs(60)),
            ended_instant: None,
            chat: Vec::new(),
        };

        self.games
            .write()
            .await
            .insert(game_id.clone(), Arc::new(Mutex::new(live)));
        self.spawn_background_ticker();

        Ok(game_id)
    }

    pub async fn join_game(
        &self,
        game_id: &str,
        conn_id: u64,
        user_id: &str,
        tx: mpsc::Sender<ServerWsMessage>,
    ) -> Result<(), (WsErrorCode, String)> {
        let game_arc = {
            let map = self.games.read().await;
            map.get(game_id).cloned()
        };

        let Some(game_arc) = game_arc else {
            // Fall back to DB for completed/aborted games not in memory
            let mut detail = self
                .get_game_detail_from_db(game_id)
                .await
                .map_err(|_| (WsErrorCode::NotFound, "Game not found".to_string()))?;
            if detail.opponent_type == "bot" && !detail.is_shared {
                let can_view = can_view_unshared_bot_game(
                    &self.pool,
                    Some(user_id),
                    detail.white.id.as_deref(),
                    detail.black.id.as_deref(),
                )
                .await;
                if !can_view {
                    detail.anonymize_bot_player();
                }
            }
            let chat = load_recent_chat_messages(&self.pool, game_id)
                .await
                .unwrap_or_default();
            let state = detail_to_live_state(&detail, user_id, chat);
            let _ = tx.try_send(ServerWsMessage::GameState { state });
            return Ok(());
        };

        let now = Instant::now();
        let (state_msg, opp_status_target) = {
            let mut g = game_arc.lock().await;
            let mut opp_status: Option<(&'static str, ServerWsMessage)> = None;

            if g.white_id.as_deref() == Some(user_id) {
                let was_disconnected = g.white_conns.is_empty();
                g.white_conns.insert(conn_id);
                g.player_senders.insert(conn_id, ("white".to_string(), tx.clone()));
                if was_disconnected {
                    g.dual_disconnect_deadline = None;
                    opp_status = Some((
                        "black",
                        ServerWsMessage::GameOpponentStatus {
                            game_id: g.game_id.clone(),
                            connected: true,
                            grace_seconds_remaining: None,
                        },
                    ));
                }
            } else if g.black_id.as_deref() == Some(user_id) {
                let was_disconnected = g.black_conns.is_empty();
                g.black_conns.insert(conn_id);
                g.player_senders.insert(conn_id, ("black".to_string(), tx.clone()));
                if was_disconnected {
                    g.dual_disconnect_deadline = None;
                    opp_status = Some((
                        "white",
                        ServerWsMessage::GameOpponentStatus {
                            game_id: g.game_id.clone(),
                            connected: true,
                            grace_seconds_remaining: None,
                        },
                    ));
                }
            } else {
                if g.opponent_type == "bot" && !g.is_shared {
                    return Err((WsErrorCode::NotFound, "Game not found".to_string()));
                }
                if !g.spectator_conns.contains_key(&conn_id)
                    && g.spectator_conns.len() >= self.config.max_spectators_per_game
                {
                    return Err((
                        WsErrorCode::CapacityReached,
                        "Spectator capacity reached".to_string(),
                    ));
                }
                g.spectator_conns.insert(conn_id, tx.clone());
            }

            let state = g.to_live_state(Some(user_id), now);
            (ServerWsMessage::GameState { state }, opp_status)
        };

        let _ = tx.try_send(state_msg);
        if let Some((target_color, msg)) = opp_status_target {
            let g = game_arc.lock().await;
            g.broadcast_to_color(target_color, &msg);
        }
        Ok(())
    }

    pub async fn leave_game(&self, game_id: &str, conn_id: u64) {
        let game_arc = {
            let map = self.games.read().await;
            map.get(game_id).cloned()
        };
        let Some(game_arc) = game_arc else {
            return;
        };

        let mut g = game_arc.lock().await;
        g.spectator_conns.remove(&conn_id);
        g.player_senders.remove(&conn_id);

        let white_removed = g.white_conns.remove(&conn_id);
        let black_removed = g.black_conns.remove(&conn_id);

        if g.status == "active" {
            if white_removed && g.white_conns.is_empty() {
                g.broadcast_to_color(
                    "black",
                    &ServerWsMessage::GameOpponentStatus {
                        game_id: g.game_id.clone(),
                        connected: false,
                        grace_seconds_remaining: Some(DISCONNECT_GRACE_SECS),
                    },
                );
            }
            if black_removed && g.black_conns.is_empty() {
                g.broadcast_to_color(
                    "white",
                    &ServerWsMessage::GameOpponentStatus {
                        game_id: g.game_id.clone(),
                        connected: false,
                        grace_seconds_remaining: Some(DISCONNECT_GRACE_SECS),
                    },
                );
            }
            if (white_removed || black_removed) && g.white_conns.is_empty() && g.black_conns.is_empty() {
                g.dual_disconnect_deadline =
                    Some(Instant::now() + Duration::from_secs(DISCONNECT_GRACE_SECS));
            }
        }
    }

    pub async fn apply_move(
        &self,
        game_id: &str,
        user_id: &str,
        uci: &str,
        seq: usize,
    ) -> Result<(), (WsErrorCode, String)> {
        let game_arc = {
            let map = self.games.read().await;
            map.get(game_id).cloned()
        }
        .ok_or_else(|| (WsErrorCode::NotFound, "Game not found".to_string()))?;

        let now = Instant::now();
        let now_str = Utc::now().to_rfc3339();

        let mut g = game_arc.lock().await;
        if g.status != "active" {
            return Err((
                WsErrorCode::GameAlreadyEnded,
                "Game has already ended".to_string(),
            ));
        }

        let player_color = g
            .player_color(user_id)
            .ok_or_else(|| (WsErrorCode::Unauthorized, "You are not a player in this game".to_string()))?;

        let expected_color = match g.position.turn() {
            Color::White => "white",
            Color::Black => "black",
        };
        if player_color != expected_color {
            return Err((WsErrorCode::NotYourTurn, "It is not your turn".to_string()));
        }

        let current_seq = g.moves.len();
        if seq != current_seq {
            g.broadcast(&ServerWsMessage::GameMoveRejected {
                game_id: game_id.to_string(),
                seq,
                reason: format!("Stale move seq: expected {current_seq}, got {seq}"),
            });
            return Err((
                WsErrorCode::StaleMove,
                format!("Stale move seq: expected {current_seq}, got {seq}"),
            ));
        }

        // Validate chess move before mutating clock
        let mut test_pos = g.position.clone();
        let applied = match test_pos.apply_uci(uci) {
            Ok(a) => a,
            Err(reason) => {
                return Err((WsErrorCode::IllegalMove, reason));
            }
        };

        let mut next_clock = g.clock.clone();
        match next_clock.on_move(now) {
            ClockMoveOutcome::Timeout { loser, .. } => {
                let result = match loser {
                    Color::White => "0-1",
                    Color::Black => "1-0",
                };
                let rated = g.rated;
                g.clock = next_clock;
                self.finalize_game_locked(&mut g, "completed", result, "timeout", rated)
                    .await
                    .map_err(|e| (WsErrorCode::InvalidPayload, e.to_string()))?;
            }
            ClockMoveOutcome::Ok { white_ms, black_ms } => {
                let ply = g.moves.len() + 1;
                let mv_rec = MoveRecord {
                    ply,
                    uci: applied.uci,
                    san: applied.san,
                    fen: applied.fen.clone(),
                    white_ms,
                    black_ms,
                };
                let mut next_moves = g.moves.clone();
                next_moves.push(mv_rec.clone());
                let pgn_res = applied.game_end.map(|(r, _)| r).unwrap_or("*");
                let next_pgn = build_pgn_with_fen(
                    &g.white.username,
                    &g.black.username,
                    &g.started_at,
                    &g.time_control,
                    pgn_res,
                    &g.initial_fen,
                    &next_moves,
                );
                let moves_json = serde_json::to_string(&next_moves).unwrap_or_else(|_| "[]".to_string());

                // Persist move before committing in-memory / broadcasting, while holding per-game lock
                sqlx::query(
                    "UPDATE games SET final_fen = ?, moves_json = ?, pgn = ?, white_ms = ?, black_ms = ?, last_move_at = ? WHERE id = ?",
                )
                .bind(&applied.fen)
                .bind(&moves_json)
                .bind(&next_pgn)
                .bind(white_ms)
                .bind(black_ms)
                .bind(&now_str)
                .bind(game_id)
                .execute(&self.pool)
                .await
                .map_err(|e| (WsErrorCode::InvalidPayload, e.to_string()))?;

                g.position = test_pos;
                g.clock = next_clock;
                g.draw_offer_by = None;
                g.takeback_offer_by = None;
                g.moves = next_moves;
                g.pgn = next_pgn;

                let accepted_msg = ServerWsMessage::GameMoveAccepted {
                    game_id: g.game_id.clone(),
                    seq: ply,
                    mv: mv_rec,
                    fen: applied.fen,
                    white_ms,
                    black_ms,
                    turn: applied.turn_after,
                    in_check: applied.in_check_after,
                };
                g.broadcast(&accepted_msg);

                if let Some((result, termination)) = applied.game_end {
                    let rated = g.rated;
                    self.finalize_game_locked(&mut g, "completed", result, termination, rated)
                        .await
                        .map_err(|e| (WsErrorCode::InvalidPayload, e.to_string()))?;
                }
            }
        }

        Ok(())
    }

    pub async fn resign_game(
        &self,
        game_id: &str,
        user_id: &str,
    ) -> Result<(), (WsErrorCode, String)> {
        let game_arc = self
            .get_live_game(game_id)
            .await
            .ok_or_else(|| (WsErrorCode::NotFound, "Game not found".to_string()))?;

        let mut g = game_arc.lock().await;
        if g.status != "active" {
            return Err((
                WsErrorCode::GameAlreadyEnded,
                "Game has already ended".to_string(),
            ));
        }
        let color = g
            .player_color(user_id)
            .ok_or_else(|| (WsErrorCode::Unauthorized, "Not a player".to_string()))?;
        let result = if color == "white" { "0-1" } else { "1-0" };
        let rated = g.rated;

        self.finalize_game_locked(&mut g, "completed", result, "resignation", rated)
            .await
            .map_err(|e| (WsErrorCode::InvalidPayload, e.to_string()))?;
        Ok(())
    }

    pub async fn offer_draw(
        &self,
        game_id: &str,
        user_id: &str,
    ) -> Result<(), (WsErrorCode, String)> {
        let game_arc = self
            .get_live_game(game_id)
            .await
            .ok_or_else(|| (WsErrorCode::NotFound, "Game not found".to_string()))?;

        let mut g = game_arc.lock().await;
        if g.status != "active" {
            return Err((
                WsErrorCode::GameAlreadyEnded,
                "Game has already ended".to_string(),
            ));
        }
        let color = g
            .player_color(user_id)
            .ok_or_else(|| (WsErrorCode::Unauthorized, "Not a player".to_string()))?;
        g.draw_offer_by = Some(color.to_string());
        g.broadcast(&ServerWsMessage::GameDrawOffered {
            game_id: g.game_id.clone(),
            by: color.to_string(),
        });
        Ok(())
    }

    pub async fn accept_draw(
        &self,
        game_id: &str,
        user_id: &str,
    ) -> Result<(), (WsErrorCode, String)> {
        let game_arc = self
            .get_live_game(game_id)
            .await
            .ok_or_else(|| (WsErrorCode::NotFound, "Game not found".to_string()))?;

        let mut g = game_arc.lock().await;
        if g.status != "active" {
            return Err((
                WsErrorCode::GameAlreadyEnded,
                "Game has already ended".to_string(),
            ));
        }
        let color = g
            .player_color(user_id)
            .ok_or_else(|| (WsErrorCode::Unauthorized, "Not a player".to_string()))?;
        let opponent = if color == "white" { "black" } else { "white" };
        if g.draw_offer_by.as_deref() != Some(opponent) {
            return Err((
                WsErrorCode::InvalidPayload,
                "No pending draw offer from opponent".to_string(),
            ));
        }
        let rated = g.rated;

        self.finalize_game_locked(&mut g, "completed", "1/2-1/2", "draw_agreement", rated)
            .await
            .map_err(|e| (WsErrorCode::InvalidPayload, e.to_string()))?;
        Ok(())
    }

    pub async fn decline_draw(
        &self,
        game_id: &str,
        user_id: &str,
    ) -> Result<(), (WsErrorCode, String)> {
        let game_arc = self
            .get_live_game(game_id)
            .await
            .ok_or_else(|| (WsErrorCode::NotFound, "Game not found".to_string()))?;

        let mut g = game_arc.lock().await;
        if g.status != "active" {
            return Err((
                WsErrorCode::GameAlreadyEnded,
                "Game has already ended".to_string(),
            ));
        }
        let color = g
            .player_color(user_id)
            .ok_or_else(|| (WsErrorCode::Unauthorized, "Not a player".to_string()))?;
        let opponent = if color == "white" { "black" } else { "white" };
        if g.draw_offer_by.as_deref() == Some(opponent) {
            g.draw_offer_by = None;
            g.broadcast(&ServerWsMessage::GameDrawDeclined {
                game_id: g.game_id.clone(),
            });
        }
        Ok(())
    }

    pub async fn offer_takeback(
        &self,
        game_id: &str,
        user_id: &str,
    ) -> Result<(), (WsErrorCode, String)> {
        let game_arc = self
            .get_live_game(game_id)
            .await
            .ok_or_else(|| (WsErrorCode::NotFound, "Game not found".to_string()))?;

        let mut g = game_arc.lock().await;
        if g.status != "active" {
            return Err((
                WsErrorCode::GameAlreadyEnded,
                "Game has already ended".to_string(),
            ));
        }
        let color = g
            .player_color(user_id)
            .ok_or_else(|| (WsErrorCode::Unauthorized, "Not a player".to_string()))?;

        let current_turn = if g.position.turn() == Color::White {
            "white"
        } else {
            "black"
        };
        let min_plies = if current_turn == color { 2 } else { 1 };
        if g.moves.len() < min_plies {
            return Err((
                WsErrorCode::InvalidPayload,
                "No move to take back".to_string(),
            ));
        }

        if g.takeback_offer_by.is_some() {
            return Err((
                WsErrorCode::InvalidPayload,
                "A takeback request is already pending".to_string(),
            ));
        }

        g.takeback_offer_by = Some(color.to_string());
        g.broadcast(&ServerWsMessage::GameTakebackOffered {
            game_id: g.game_id.clone(),
            by: color.to_string(),
        });
        Ok(())
    }

    pub async fn accept_takeback(
        &self,
        game_id: &str,
        user_id: &str,
    ) -> Result<(), (WsErrorCode, String)> {
        let game_arc = self
            .get_live_game(game_id)
            .await
            .ok_or_else(|| (WsErrorCode::NotFound, "Game not found".to_string()))?;

        let mut g = game_arc.lock().await;
        if g.status != "active" {
            return Err((
                WsErrorCode::GameAlreadyEnded,
                "Game has already ended".to_string(),
            ));
        }
        let color = g
            .player_color(user_id)
            .ok_or_else(|| (WsErrorCode::Unauthorized, "Not a player".to_string()))?;
        let opponent = if color == "white" { "black" } else { "white" };
        if g.takeback_offer_by.as_deref() != Some(opponent) {
            return Err((
                WsErrorCode::InvalidPayload,
                "No pending takeback request from opponent".to_string(),
            ));
        }

        let current_turn = if g.position.turn() == Color::White {
            "white"
        } else {
            "black"
        };
        let plies_to_undo = if current_turn == opponent { 2 } else { 1 };
        if g.moves.len() < plies_to_undo {
            return Err((
                WsErrorCode::InvalidPayload,
                "Not enough moves to take back".to_string(),
            ));
        }

        let new_len = g.moves.len() - plies_to_undo;
        let next_moves = g.moves[..new_len].to_vec();

        let new_pos = GamePosition::from_fen_and_moves(&g.initial_fen, &next_moves)
            .map_err(|e| (WsErrorCode::InvalidPayload, e))?;

        let (white_ms, black_ms) = if let Some(last) = next_moves.last() {
            (last.white_ms, last.black_ms)
        } else {
            (g.initial_white_ms, g.initial_black_ms)
        };
        let next_clock = GameClock::restore(
            g.clock.spec,
            white_ms,
            black_ms,
            new_pos.turn(),
            next_moves.len(),
            Instant::now(),
        );
        let next_pgn = build_pgn_with_fen(
            &g.white.username,
            &g.black.username,
            &g.started_at,
            &g.time_control,
            "*",
            &g.initial_fen,
            &next_moves,
        );
        let final_fen = new_pos.fen();
        let turn = new_pos.turn_str();
        let in_check = new_pos.in_check();
        let seq = next_moves.len();
        let moves_json = serde_json::to_string(&next_moves).unwrap_or_else(|_| "[]".to_string());
        let is_empty = next_moves.is_empty();

        sqlx::query(
            "UPDATE games SET final_fen = ?, moves_json = ?, pgn = ?, white_ms = ?, black_ms = ?, last_move_at = CASE WHEN ? THEN NULL ELSE last_move_at END WHERE id = ?",
        )
        .bind(&final_fen)
        .bind(&moves_json)
        .bind(&next_pgn)
        .bind(white_ms)
        .bind(black_ms)
        .bind(is_empty)
        .bind(game_id)
        .execute(&self.pool)
        .await
        .map_err(|e| (WsErrorCode::InvalidPayload, e.to_string()))?;

        g.moves = next_moves;
        g.position = new_pos;
        g.clock = next_clock;
        g.takeback_offer_by = None;
        g.draw_offer_by = None;
        g.pgn = next_pgn;

        g.broadcast(&ServerWsMessage::GameTakebackAccepted {
            game_id: g.game_id.clone(),
            seq,
            fen: final_fen,
            turn,
            in_check,
            white_ms,
            black_ms,
            moves: g.moves.clone(),
        });

        Ok(())
    }

    pub async fn decline_takeback(
        &self,
        game_id: &str,
        user_id: &str,
    ) -> Result<(), (WsErrorCode, String)> {
        let game_arc = self
            .get_live_game(game_id)
            .await
            .ok_or_else(|| (WsErrorCode::NotFound, "Game not found".to_string()))?;

        let mut g = game_arc.lock().await;
        if g.status != "active" {
            return Err((
                WsErrorCode::GameAlreadyEnded,
                "Game has already ended".to_string(),
            ));
        }
        let color = g
            .player_color(user_id)
            .ok_or_else(|| (WsErrorCode::Unauthorized, "Not a player".to_string()))?;
        let opponent = if color == "white" { "black" } else { "white" };
        if g.takeback_offer_by.as_deref() == Some(opponent) {
            g.takeback_offer_by = None;
            g.broadcast(&ServerWsMessage::GameTakebackDeclined {
                game_id: g.game_id.clone(),
            });
        }
        Ok(())
    }

    pub async fn cancel_takeback(
        &self,
        game_id: &str,
        user_id: &str,
    ) -> Result<(), (WsErrorCode, String)> {
        let game_arc = self
            .get_live_game(game_id)
            .await
            .ok_or_else(|| (WsErrorCode::NotFound, "Game not found".to_string()))?;

        let mut g = game_arc.lock().await;
        if g.status != "active" {
            return Err((
                WsErrorCode::GameAlreadyEnded,
                "Game has already ended".to_string(),
            ));
        }
        let color = g
            .player_color(user_id)
            .ok_or_else(|| (WsErrorCode::Unauthorized, "Not a player".to_string()))?;
        if g.takeback_offer_by.as_deref() == Some(color) {
            g.takeback_offer_by = None;
            g.broadcast(&ServerWsMessage::GameTakebackDeclined {
                game_id: g.game_id.clone(),
            });
        }
        Ok(())
    }

    pub async fn offer_rematch(
        &self,
        game_id: &str,
        user_id: &str,
    ) -> Result<(), (WsErrorCode, String)> {
        let game_arc = self
            .get_live_game(game_id)
            .await
            .ok_or_else(|| (WsErrorCode::NotFound, "Game not found".to_string()))?;

        let mut g = game_arc.lock().await;
        if g.status == "active" {
            return Err((
                WsErrorCode::InvalidPayload,
                "Game is still active".to_string(),
            ));
        }
        let color = g
            .player_color(user_id)
            .ok_or_else(|| (WsErrorCode::Unauthorized, "Not a player".to_string()))?;
        g.rematch_offer_by = Some(color.to_string());
        g.broadcast(&ServerWsMessage::GameRematchOffered {
            game_id: g.game_id.clone(),
            by: color.to_string(),
        });
        Ok(())
    }

    pub async fn accept_rematch(
        &self,
        game_id: &str,
        user_id: &str,
    ) -> Result<(), (WsErrorCode, String)> {
        let game_arc = self
            .get_live_game(game_id)
            .await
            .ok_or_else(|| (WsErrorCode::NotFound, "Game not found".to_string()))?;

        let (
            prev_white_id,
            prev_black_id,
            tc,
            prev_rated,
            prev_initial_fen,
            prev_initial_white_ms,
            prev_initial_black_ms,
            prev_is_public,
        ) = {
            let mut g = game_arc.lock().await;
            if g.status == "active" {
                return Err((
                    WsErrorCode::InvalidPayload,
                    "Game is still active".to_string(),
                ));
            }
            if g.rematch_game_id.is_some() {
                return Err((
                    WsErrorCode::InvalidPayload,
                    "Rematch already created".to_string(),
                ));
            }
            let color = g
                .player_color(user_id)
                .ok_or_else(|| (WsErrorCode::Unauthorized, "Not a player".to_string()))?;
            let opponent = if color == "white" { "black" } else { "white" };
            if g.rematch_offer_by.as_deref() != Some(opponent) {
                return Err((
                    WsErrorCode::InvalidPayload,
                    "No pending rematch offer from opponent".to_string(),
                ));
            }
            g.rematch_game_id = Some("creating".to_string());
            (
                g.white_id.clone(),
                g.black_id.clone(),
                g.time_control.clone(),
                g.rated,
                g.initial_fen.clone(),
                g.initial_white_ms,
                g.initial_black_ms,
                g.is_public,
            )
        };

        let (Some(wid), Some(bid)) = (prev_white_id, prev_black_id) else {
            game_arc.lock().await.rematch_game_id = None;
            return Err((
                WsErrorCode::InvalidPayload,
                "Cannot rematch bot game".to_string(),
            ));
        };

        let new_white: UserRow = match sqlx::query_as("SELECT * FROM users WHERE id = ?")
            .bind(&bid)
            .fetch_one(&self.pool)
            .await
        {
            Ok(u) => u,
            Err(e) => {
                game_arc.lock().await.rematch_game_id = None;
                return Err((WsErrorCode::NotFound, e.to_string()));
            }
        };
        let new_black: UserRow = match sqlx::query_as("SELECT * FROM users WHERE id = ?")
            .bind(&wid)
            .fetch_one(&self.pool)
            .await
        {
            Ok(u) => u,
            Err(e) => {
                game_arc.lock().await.rematch_game_id = None;
                return Err((WsErrorCode::NotFound, e.to_string()));
            }
        };

        let Some(spec) = TimeControlSpec::parse(&tc) else {
            game_arc.lock().await.rematch_game_id = None;
            return Err((WsErrorCode::InvalidPayload, "Invalid time control".to_string()));
        };
        let custom_initial_fen = (prev_initial_fen != INITIAL_FEN).then_some(prev_initial_fen.as_str());
        // Swap initial clock budgets so each player keeps their time-odds handicap when colors swap
        let custom_white_ms = (!spec.is_unlimited && prev_initial_black_ms != spec.base_ms)
            .then_some(prev_initial_black_ms);
        let custom_black_ms = (!spec.is_unlimited && prev_initial_white_ms != spec.base_ms)
            .then_some(prev_initial_white_ms);
        let has_odds =
            custom_initial_fen.is_some() || custom_white_ms.is_some() || custom_black_ms.is_some();

        let mut rated = prev_rated && !spec.is_unlimited && !has_odds;
        if rated {
            rated = match can_be_rated(
                &self.pool,
                &self.config,
                &new_white.id,
                &new_black.id,
                spec.category,
            )
            .await
            {
                Ok(v) => v,
                Err(e) => {
                    game_arc.lock().await.rematch_game_id = None;
                    return Err((WsErrorCode::InvalidPayload, e.to_string()));
                }
            };
        }

        let new_game_id = match self
            .create_live_game_with_options(
                &new_white,
                &new_black,
                spec,
                rated,
                custom_initial_fen,
                custom_white_ms,
                custom_black_ms,
                prev_is_public,
            )
            .await
        {
            Ok(id) => id,
            Err(e) => {
                game_arc.lock().await.rematch_game_id = None;
                return Err((WsErrorCode::CapacityReached, e.to_string()));
            }
        };

        let mut g = game_arc.lock().await;
        g.rematch_game_id = Some(new_game_id.clone());
        let msg = ServerWsMessage::GameRematchCreated {
            game_id: g.game_id.clone(),
            new_game_id,
        };
        for (_, tx) in g.player_senders.values() {
            let _ = tx.try_send(msg.clone());
        }
        Ok(())
    }

    pub async fn finalize_game(
        &self,
        game_arc: &Arc<Mutex<LiveGame>>,
        status: &str,
        result: &str,
        termination: &str,
        apply_rated: bool,
    ) -> Result<(), AppError> {
        let mut g = game_arc.lock().await;
        self.finalize_game_locked(&mut g, status, result, termination, apply_rated)
            .await
    }

    pub async fn abort_game_if_active(&self, game_id: &str) -> Result<(), AppError> {
        if let Some(arc) = self.get_live_game(game_id).await {
            let mut g = arc.lock().await;
            if g.status == "active" {
                self.finalize_game_locked(&mut g, "aborted", "*", "aborted", false)
                    .await?;
            }
        } else {
            let now_str = Utc::now().to_rfc3339();
            sqlx::query(
                "UPDATE games SET status = 'aborted', result = '*', termination = 'aborted', ended_at = ? WHERE id = ? AND status = 'active'",
            )
            .bind(&now_str)
            .bind(game_id)
            .execute(&self.pool)
            .await?;
        }
        Ok(())
    }

    async fn finalize_game_locked(
        &self,
        g: &mut LiveGame,
        status: &str,
        result: &str,
        termination: &str,
        apply_rated: bool,
    ) -> Result<(), AppError> {
        if g.status != "active" {
            return Ok(());
        }
        let ended_at = Utc::now().to_rfc3339();
        let has_odds = g.initial_fen != INITIAL_FEN
            || (!g.clock.spec.is_unlimited
                && (g.initial_white_ms != g.clock.spec.base_ms
                    || g.initial_black_ms != g.clock.spec.base_ms));
        let effective_rated = apply_rated
            && !has_odds
            && g.category != "unlimited"
            && g.moves.len() >= 2
            && result != "*";
        let next_pgn = build_pgn_with_fen(
            &g.white.username,
            &g.black.username,
            &g.started_at,
            &g.time_control,
            result,
            &g.initial_fen,
            &g.moves,
        );
        let final_fen = g.position.fen();
        let moves_json = serde_json::to_string(&g.moves).unwrap_or_else(|_| "[]".to_string());

        let mut tx = self.pool.begin().await?;
        let (w_after, b_after) = apply_game_outcome(
            &mut *tx,
            &g.game_id,
            g.white_id.as_deref(),
            g.black_id.as_deref(),
            &g.category,
            effective_rated,
            result,
            g.moves.len(),
        )
        .await?;

        sqlx::query(
            "UPDATE games SET rated = ?, status = ?, result = ?, termination = ?, final_fen = ?, moves_json = ?, pgn = ?,
             white_ms = ?, black_ms = ?, white_rating_after = ?, black_rating_after = ?, ended_at = ? WHERE id = ?",
        )
        .bind(if effective_rated { 1_i64 } else { 0_i64 })
        .bind(status)
        .bind(result)
        .bind(termination)
        .bind(&final_fen)
        .bind(&moves_json)
        .bind(&next_pgn)
        .bind(g.clock.white_ms)
        .bind(g.clock.black_ms)
        .bind(w_after)
        .bind(b_after)
        .bind(&ended_at)
        .bind(&g.game_id)
        .execute(&mut *tx)
        .await?;

        tx.commit().await?;

        g.rated = effective_rated;
        g.status = status.to_string();
        g.result = Some(result.to_string());
        g.termination = Some(termination.to_string());
        g.ended_at = Some(ended_at);
        g.ended_instant = Some(Instant::now());
        g.draw_offer_by = None;
        g.takeback_offer_by = None;
        g.dual_disconnect_deadline = None;
        g.pgn = next_pgn;
        g.white_rating_after = w_after;
        g.black_rating_after = b_after;
        g.broadcast(&ServerWsMessage::GameEnded {
            game_id: g.game_id.clone(),
            result: result.to_string(),
            termination: termination.to_string(),
            white_rating_after: w_after,
            black_rating_after: b_after,
        });

        let rt = self.clone();
        let gid = g.game_id.clone();
        tokio::spawn(async move {
            let _ = crate::routes::tournaments::sync_tournament_for_game(
                &rt.pool,
                &rt.config,
                &rt,
                &gid,
            )
            .await;
        });

        Ok(())
    }

    pub async fn send_chat(
        &self,
        game_id: &str,
        user_id: &str,
        username: &str,
        raw_text: &str,
    ) -> Result<(), (WsErrorCode, String)> {
        let cleaned: String = raw_text.chars().filter(|c| !c.is_control()).collect();
        let trimmed = cleaned.trim().to_string();
        if trimmed.is_empty() {
            return Err((
                WsErrorCode::InvalidPayload,
                "Chat message cannot be empty".to_string(),
            ));
        }
        if trimmed.chars().count() > 280 {
            return Err((
                WsErrorCode::InvalidPayload,
                "Chat message exceeds 280 characters".to_string(),
            ));
        }

        let game_arc = self
            .get_live_game(game_id)
            .await
            .ok_or_else(|| (WsErrorCode::NotFound, "Game not found".to_string()))?;

        {
            let g = game_arc.lock().await;
            if g.player_color(user_id).is_none() {
                return Err((
                    WsErrorCode::Unauthorized,
                    "Only players in this game can send chat messages".to_string(),
                ));
            }
        }

        let created_at = Utc::now().to_rfc3339();
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO game_chat_messages (game_id, sender_id, sender_username, text, created_at)
             VALUES (?, ?, ?, ?, ?) RETURNING id",
        )
        .bind(game_id)
        .bind(user_id)
        .bind(username)
        .bind(&trimmed)
        .bind(&created_at)
        .fetch_one(&self.pool)
        .await
        .map_err(|e| (WsErrorCode::InvalidPayload, e.to_string()))?;

        let message = ChatMessage {
            id,
            sender_id: user_id.to_string(),
            sender_username: username.to_string(),
            text: trimmed,
            created_at,
        };

        let mut g = game_arc.lock().await;
        g.chat.push(message.clone());
        if g.chat.len() > 50 {
            let excess = g.chat.len() - 50;
            g.chat.drain(0..excess);
        }
        g.broadcast_to_players(&ServerWsMessage::GameChatMessage {
            game_id: game_id.to_string(),
            message,
        });
        Ok(())
    }

    pub async fn get_live_game(&self, game_id: &str) -> Option<Arc<Mutex<LiveGame>>> {
        let map = self.games.read().await;
        map.get(game_id).cloned()
    }

    pub async fn get_game_detail_from_db(&self, game_id: &str) -> Result<GameDetail, AppError> {
        let row: Option<GameRow> = sqlx::query_as("SELECT * FROM games WHERE id = ?")
            .bind(game_id)
            .fetch_optional(&self.pool)
            .await?;

        let row = row.ok_or_else(|| AppError::not_found("NOT_FOUND", "Game not found"))?;
        let white = match &row.white_id {
            Some(id) => load_player_summary(&self.pool, id, &row.category).await?,
            None => PlayerSummary::bot(row.bot_level.unwrap_or(1)),
        };
        let black = match &row.black_id {
            Some(id) => load_player_summary(&self.pool, id, &row.category).await?,
            None => PlayerSummary::bot(row.bot_level.unwrap_or(1)),
        };
        let moves: Vec<MoveRecord> = serde_json::from_str(&row.moves_json).unwrap_or_default();

        Ok(GameDetail {
            game_id: row.id,
            time_control: row.time_control,
            category: row.category,
            rated: row.rated != 0,
            opponent_type: row.opponent_type,
            bot_level: row.bot_level,
            status: row.status,
            result: row.result,
            termination: row.termination,
            white,
            black,
            initial_fen: row.initial_fen,
            final_fen: row.final_fen,
            pgn: row.pgn,
            moves,
            white_ms: row.white_ms,
            black_ms: row.black_ms,
            opening_eco: row.opening_eco,
            opening_name: row.opening_name,
            white_rating_before: row.white_rating_before,
            black_rating_before: row.black_rating_before,
            white_rating_after: row.white_rating_after,
            black_rating_after: row.black_rating_after,
            is_shared: row.is_shared != 0,
            started_at: row.started_at,
            ended_at: row.ended_at,
        })
    }
}

pub async fn load_player_summary(
    pool: &SqlitePool,
    user_id: &str,
    category: &str,
) -> Result<PlayerSummary, AppError> {
    let user: Option<UserRow> = sqlx::query_as("SELECT * FROM users WHERE id = ?")
        .bind(user_id)
        .fetch_optional(pool)
        .await?;
    match user {
        Some(u) => Ok(PlayerSummary::from_user(&u, category)),
        None => Ok(PlayerSummary {
            id: Some(user_id.to_string()),
            username: "Unknown".to_string(),
            rating: None,
            is_claimed: false,
            is_bot: None,
            bot_level: None,
        }),
    }
}

#[derive(Debug, FromRow)]
struct GameChatRow {
    id: i64,
    sender_id: String,
    sender_username: String,
    text: String,
    created_at: String,
}

async fn load_recent_chat_messages(
    pool: &SqlitePool,
    game_id: &str,
) -> Result<Vec<ChatMessage>, AppError> {
    let mut rows: Vec<GameChatRow> = sqlx::query_as(
        "SELECT id, sender_id, sender_username, text, created_at
         FROM game_chat_messages WHERE game_id = ? ORDER BY id DESC LIMIT 50",
    )
    .bind(game_id)
    .fetch_all(pool)
    .await?;
    rows.reverse();
    Ok(rows
        .into_iter()
        .map(|r| ChatMessage {
            id: r.id,
            sender_id: r.sender_id,
            sender_username: r.sender_username,
            text: r.text,
            created_at: r.created_at,
        })
        .collect())
}

pub async fn are_accepted_friends(pool: &SqlitePool, user_a: &str, user_b: &str) -> bool {
    if user_a == user_b {
        return true;
    }
    sqlx::query_scalar::<_, i64>(
        "SELECT 1 FROM friendships
         WHERE status = 'accepted'
           AND ((requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?))
         LIMIT 1",
    )
    .bind(user_a)
    .bind(user_b)
    .bind(user_b)
    .bind(user_a)
    .fetch_optional(pool)
    .await
    .ok()
    .flatten()
    .is_some()
}

pub async fn can_view_unshared_bot_game(
    pool: &SqlitePool,
    caller_id: Option<&str>,
    white_id: Option<&str>,
    black_id: Option<&str>,
) -> bool {
    let Some(uid) = caller_id else {
        return false;
    };
    if white_id == Some(uid) || black_id == Some(uid) {
        return true;
    }
    if let Some(owner_id) = white_id.or(black_id) {
        return are_accepted_friends(pool, uid, owner_id).await;
    }
    false
}

fn detail_to_live_state(
    detail: &GameDetail,
    viewer_id: &str,
    chat: Vec<ChatMessage>,
) -> LiveGameState {
    let your_color = if detail.white.id.as_deref() == Some(viewer_id) {
        "white"
    } else if detail.black.id.as_deref() == Some(viewer_id) {
        "black"
    } else {
        "spectator"
    }
    .to_string();

    let is_spectator = your_color == "spectator";
    let turn = detail
        .final_fen
        .split(' ')
        .nth(1)
        .unwrap_or("w")
        .to_string();

    LiveGameState {
        game_id: detail.game_id.clone(),
        seq: detail.moves.len(),
        time_control: detail.time_control.clone(),
        category: detail.category.clone(),
        rated: detail.rated,
        opponent_type: detail.opponent_type.clone(),
        bot_level: detail.bot_level,
        status: detail.status.clone(),
        result: detail.result.clone(),
        termination: detail.termination.clone(),
        white: detail.white.clone(),
        black: detail.black.clone(),
        your_color,
        initial_fen: detail.initial_fen.clone(),
        fen: detail.final_fen.clone(),
        turn,
        in_check: false,
        white_ms: detail.white_ms,
        black_ms: detail.black_ms,
        moves: detail.moves.clone(),
        draw_offer_by: None,
        takeback_offer_by: None,
        rematch_offer_by: None,
        white_connected: false,
        black_connected: false,
        spectator_count: 0,
        chat: if is_spectator {
            None
        } else {
            Some(chat)
        },
    }
}
