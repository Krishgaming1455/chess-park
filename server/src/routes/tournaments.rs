use crate::{
    auth::session::require_session_user,
    clock::TimeControlSpec,
    config::Config,
    game::{
        types::{BotMatchLiveState, ServerWsMessage},
        RealtimeState,
    },
    models::{AppError, UserRow},
    AppState,
};
use axum::{
    extract::{Path, State},
    Json,
};
use axum_extra::extract::cookie::CookieJar;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use std::{
    collections::HashMap,
    sync::{Arc, OnceLock},
};
use tokio::sync::Mutex;
use uuid::Uuid;

static TOURNAMENT_LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();

async fn acquire_tournament_lock(tournament_id: &str) -> tokio::sync::OwnedMutexGuard<()> {
    let map_mutex = TOURNAMENT_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let lock_arc = {
        let mut map = map_mutex.lock().await;
        if map.len() > 128 {
            map.retain(|_, v| Arc::strong_count(v) > 1);
        }
        map.entry(tournament_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    };
    lock_arc.lock_owned().await
}

#[derive(Debug, FromRow)]
struct TournamentRow {
    id: String,
    name: String,
    creator_id: String,
    creator_username: String,
    time_control: String,
    category: String,
    rated: i64,
    bot_level: i64,
    status: String,
    current_round: i64,
    total_rounds: i64,
    created_at: String,
    started_at: Option<String>,
    ended_at: Option<String>,
    participant_count: i64,
}

#[derive(Debug, FromRow)]
struct ParticipantRow {
    user_id: String,
    username: String,
    score: f64,
    games_played: i64,
    joined_at: String,
}

#[derive(Debug, FromRow)]
struct MatchRow {
    id: String,
    round_number: i64,
    white_id: Option<String>,
    black_id: Option<String>,
    white_username: Option<String>,
    black_username: Option<String>,
    is_bot_match: i64,
    bot_level: Option<i64>,
    game_id: Option<String>,
    status: String,
    result: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TournamentSummary {
    pub id: String,
    pub name: String,
    pub creator_id: String,
    pub creator_username: String,
    pub time_control: String,
    pub category: String,
    pub rated: bool,
    pub bot_level: i64,
    pub status: String,
    pub current_round: i64,
    pub total_rounds: i64,
    pub participant_count: i64,
    pub created_at: String,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TournamentParticipant {
    pub user_id: String,
    pub username: String,
    pub score: f64,
    pub games_played: i64,
    pub joined_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TournamentMatch {
    pub id: String,
    pub round_number: i64,
    pub white_id: Option<String>,
    pub black_id: Option<String>,
    pub white_username: Option<String>,
    pub black_username: Option<String>,
    pub is_bot_match: bool,
    pub bot_level: Option<i64>,
    pub game_id: Option<String>,
    pub status: String,
    pub result: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TournamentDetail {
    pub tournament: TournamentSummary,
    pub participants: Vec<TournamentParticipant>,
    pub matches: Vec<TournamentMatch>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTournamentRequest {
    pub name: String,
    pub time_control: String,
    #[serde(default)]
    pub rated: bool,
    pub bot_level: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotMatchResultRequest {
    pub result: String, // "1-0" | "0-1" | "1/2-1/2"
    pub game_id: Option<String>,
}

pub async fn list_tournaments(
    State(state): State<AppState>,
) -> Result<Json<Vec<TournamentSummary>>, AppError> {
    let rows: Vec<TournamentRow> = sqlx::query_as(
        "SELECT t.id, t.name, t.creator_id, u.username AS creator_username,
                t.time_control, t.category, t.rated, t.bot_level, t.status,
                t.current_round, t.total_rounds, t.created_at, t.started_at, t.ended_at,
                (SELECT COUNT(*) FROM tournament_participants tp WHERE tp.tournament_id = t.id) AS participant_count
         FROM tournaments t
         JOIN users u ON u.id = t.creator_id
         ORDER BY CASE t.status WHEN 'active' THEN 0 WHEN 'open' THEN 1 ELSE 2 END, t.created_at DESC
         LIMIT 50",
    )
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(rows.into_iter().map(row_to_summary).collect()))
}

pub async fn create_tournament(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(req): Json<CreateTournamentRequest>,
) -> Result<Json<TournamentSummary>, AppError> {
    let (_, user) = require_session_user(&state, &jar).await?;
    let name = req.name.trim();
    if name.len() < 2 || name.len() > 60 {
        return Err(AppError::bad_request(
            "INVALID_INPUT",
            "Tournament name must be 2 to 60 characters",
        ));
    }
    let spec = TimeControlSpec::parse(req.time_control.trim()).ok_or_else(|| {
        AppError::bad_request("INVALID_TIME_CONTROL", "Unsupported time control")
    })?;
    let rated = if spec.is_unlimited { false } else { req.rated };
    let bot_level = req.bot_level.unwrap_or(0).clamp(0, 10);

    let open_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM tournaments WHERE creator_id = ? AND status = 'open'",
    )
    .bind(&user.id)
    .fetch_one(&state.pool)
    .await?;
    if open_count >= 5 {
        return Err(AppError::too_many_requests(
            "TOO_MANY_OPEN_TOURNAMENTS",
            "You already have 5 open tournaments; start or delete one before creating another",
        ));
    }

    let id = Uuid::new_v4().to_string();
    let now_str = Utc::now().to_rfc3339();

    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "INSERT INTO tournaments (id, name, creator_id, time_control, category, rated, bot_level, status, current_round, total_rounds, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', 0, 0, ?)",
    )
    .bind(&id)
    .bind(name)
    .bind(&user.id)
    .bind(spec.name)
    .bind(spec.category)
    .bind(if rated { 1_i64 } else { 0_i64 })
    .bind(bot_level)
    .bind(&now_str)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO tournament_participants (tournament_id, user_id, score, games_played, joined_at)
         VALUES (?, ?, 0.0, 0, ?)",
    )
    .bind(&id)
    .bind(&user.id)
    .bind(&now_str)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(TournamentSummary {
        id,
        name: name.to_string(),
        creator_id: user.id,
        creator_username: user.username,
        time_control: spec.name.to_string(),
        category: spec.category.to_string(),
        rated,
        bot_level,
        status: "open".to_string(),
        current_round: 0,
        total_rounds: 0,
        participant_count: 1,
        created_at: now_str,
        started_at: None,
        ended_at: None,
    }))
}

pub async fn get_tournament(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<TournamentDetail>, AppError> {
    let status: Option<String> =
        sqlx::query_scalar("SELECT status FROM tournaments WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.pool)
            .await?;
    let status = status.ok_or_else(|| AppError::not_found("NOT_FOUND", "Tournament not found"))?;
    if status == "active" {
        sync_tournament_state_parts(&state.pool, &state.config, &state.realtime, &id).await?;
    }
    load_tournament_detail(&state.pool, &id).await.map(Json)
}

pub async fn join_tournament(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Json<TournamentDetail>, AppError> {
    let (_, user) = require_session_user(&state, &jar).await?;
    let _guard = acquire_tournament_lock(&id).await;
    let status: Option<String> =
        sqlx::query_scalar("SELECT status FROM tournaments WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.pool)
            .await?;
    let status = status.ok_or_else(|| AppError::not_found("NOT_FOUND", "Tournament not found"))?;
    if status != "open" {
        return Err(AppError::conflict(
            "TOURNAMENT_STARTED",
            "Tournament is no longer open for joining",
        ));
    }

    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM tournament_participants WHERE tournament_id = ?",
    )
    .bind(&id)
    .fetch_one(&state.pool)
    .await?;
    if count >= 20 {
        return Err(AppError::conflict(
            "TOURNAMENT_FULL",
            "Tournament has reached the 20-player limit",
        ));
    }

    let now_str = Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT OR IGNORE INTO tournament_participants (tournament_id, user_id, score, games_played, joined_at)
         VALUES (?, ?, 0.0, 0, ?)",
    )
    .bind(&id)
    .bind(&user.id)
    .bind(&now_str)
    .execute(&state.pool)
    .await?;

    load_tournament_detail(&state.pool, &id).await.map(Json)
}

pub async fn leave_tournament(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Json<TournamentDetail>, AppError> {
    let (_, user) = require_session_user(&state, &jar).await?;
    let _guard = acquire_tournament_lock(&id).await;
    let row: Option<(String, String)> =
        sqlx::query_as("SELECT status, creator_id FROM tournaments WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.pool)
            .await?;
    let (status, creator_id) =
        row.ok_or_else(|| AppError::not_found("NOT_FOUND", "Tournament not found"))?;
    if status != "open" {
        return Err(AppError::conflict(
            "TOURNAMENT_STARTED",
            "Cannot leave after tournament has started",
        ));
    }
    if creator_id == user.id {
        return Err(AppError::bad_request(
            "CREATOR_CANNOT_LEAVE",
            "Tournament creator cannot leave",
        ));
    }

    sqlx::query(
        "DELETE FROM tournament_participants WHERE tournament_id = ? AND user_id = ?",
    )
    .bind(&id)
    .bind(&user.id)
    .execute(&state.pool)
    .await?;

    load_tournament_detail(&state.pool, &id).await.map(Json)
}

pub async fn start_tournament(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Json<TournamentDetail>, AppError> {
    let (_, user) = require_session_user(&state, &jar).await?;
    let _guard = acquire_tournament_lock(&id).await;
    let row: Option<(String, String, i64)> =
        sqlx::query_as("SELECT status, creator_id, bot_level FROM tournaments WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.pool)
            .await?;
    let (status, creator_id, bot_level) =
        row.ok_or_else(|| AppError::not_found("NOT_FOUND", "Tournament not found"))?;
    if creator_id != user.id {
        return Err(AppError::forbidden("FORBIDDEN", "Only the creator can start the tournament"));
    }
    if status != "open" {
        return Err(AppError::conflict(
            "TOURNAMENT_STARTED",
            "Tournament has already started",
        ));
    }

    let players: Vec<String> = sqlx::query_scalar(
        "SELECT user_id FROM tournament_participants WHERE tournament_id = ? ORDER BY joined_at ASC",
    )
    .bind(&id)
    .fetch_all(&state.pool)
    .await?;

    if players.len() < 2 {
        return Err(AppError::bad_request(
            "NOT_ENOUGH_PLAYERS",
            "Need at least 2 players to start a tournament",
        ));
    }

    // Round-robin schedule (circle method). If odd number of players (e.g., 3),
    // add None as a virtual Bot slot so each round one player plays the Bot while others play human vs human.
    let mut slots: Vec<Option<String>> = players.into_iter().map(Some).collect();
    if slots.len() % 2 == 1 {
        slots.push(None);
    }
    let n = slots.len();
    let total_rounds = (n - 1) as i64;
    let now_str = Utc::now().to_rfc3339();

    let mut tx = state.pool.begin().await?;
    let mut rotating = slots[1..].to_vec();
    for round_idx in 0..(n - 1) {
        let round_number = (round_idx + 1) as i64;
        let mut round_list = Vec::with_capacity(n);
        round_list.push(slots[0].clone());
        round_list.extend(rotating.iter().cloned());

        for pair_idx in 0..(n / 2) {
            let p1 = round_list[pair_idx].clone();
            let p2 = round_list[n - 1 - pair_idx].clone();
            let swap = if pair_idx == 0 {
                round_idx % 2 == 1
            } else {
                (round_idx + pair_idx) % 2 == 1
            };
            let (white_id, black_id) = if swap { (p2, p1) } else { (p1, p2) };

            let is_bot_match = white_id.is_none() || black_id.is_none();
            let match_id = Uuid::new_v4().to_string();
            sqlx::query(
                "INSERT INTO tournament_matches (id, tournament_id, round_number, white_id, black_id, is_bot_match, bot_level, game_id, status, result, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'pending', NULL, ?)",
            )
            .bind(&match_id)
            .bind(&id)
            .bind(round_number)
            .bind(&white_id)
            .bind(&black_id)
            .bind(if is_bot_match { 1_i64 } else { 0_i64 })
            .bind(if is_bot_match { Some(bot_level) } else { None })
            .bind(&now_str)
            .execute(&mut *tx)
            .await?;
        }

        if let Some(last) = rotating.pop() {
            rotating.insert(0, last);
        }
    }

    let started = sqlx::query(
        "UPDATE tournaments SET status = 'active', current_round = 1, total_rounds = ?, started_at = ? WHERE id = ? AND status = 'open'",
    )
    .bind(total_rounds)
    .bind(&now_str)
    .bind(&id)
    .execute(&mut *tx)
    .await?;

    tx.commit().await?;

    if started.rows_affected() == 1 {
        activate_round_matches(&state.pool, &state.config, &state.realtime, &id, 1).await?;
    }
    load_tournament_detail(&state.pool, &id).await.map(Json)
}

pub async fn submit_bot_match_result(
    State(state): State<AppState>,
    jar: CookieJar,
    Path((tournament_id, match_id)): Path<(String, String)>,
    Json(req): Json<BotMatchResultRequest>,
) -> Result<Json<TournamentDetail>, AppError> {
    let (_, user) = require_session_user(&state, &jar).await?;
    let _guard = acquire_tournament_lock(&tournament_id).await;
    let row: Option<(Option<String>, Option<String>, i64, Option<i64>, String)> = sqlx::query_as(
        "SELECT white_id, black_id, is_bot_match, bot_level, status
         FROM tournament_matches
         WHERE id = ? AND tournament_id = ?",
    )
    .bind(&match_id)
    .bind(&tournament_id)
    .fetch_optional(&state.pool)
    .await?;

    let (white_id, black_id, is_bot_match, match_bot_level, status) =
        row.ok_or_else(|| AppError::not_found("NOT_FOUND", "Tournament match not found"))?;
    if is_bot_match == 0 {
        return Err(AppError::bad_request(
            "NOT_A_BOT_MATCH",
            "Only bot bye matches can be reported here",
        ));
    }
    if white_id.as_deref() != Some(&user.id) && black_id.as_deref() != Some(&user.id) {
        return Err(AppError::forbidden("FORBIDDEN", "You are not a player in this match"));
    }
    if status == "completed" {
        sync_tournament_state_locked(&state.pool, &state.config, &state.realtime, &tournament_id)
            .await?;
        return load_tournament_detail(&state.pool, &tournament_id)
            .await
            .map(Json);
    }
    if status != "active" {
        return Err(AppError::conflict(
            "MATCH_NOT_ACTIVE",
            "This round match is not active yet",
        ));
    }

    let result = match req.result.as_str() {
        "1-0" | "0-1" | "1/2-1/2" => req.result.as_str(),
        _ => {
            return Err(AppError::bad_request(
                "INVALID_RESULT",
                "Result must be 1-0, 0-1, or 1/2-1/2",
            ))
        }
    };

    let Some(ref gid) = req.game_id else {
        return Err(AppError::bad_request(
            "GAME_ID_REQUIRED",
            "A valid saved bot gameId is required to report a tournament bot match result",
        ));
    };
    let validated_game_id: Option<String> = {
        let player_is_white = white_id.as_deref() == Some(user.id.as_str());
        let side_cond = if player_is_white {
            "white_id = ?"
        } else {
            "black_id = ?"
        };
        let expected_bot_level: i64 = match match_bot_level {
            Some(lvl) => lvl,
            None => sqlx::query_scalar("SELECT bot_level FROM tournaments WHERE id = ?")
                .bind(&tournament_id)
                .fetch_optional(&state.pool)
                .await?
                .unwrap_or(0),
        };
        let query_sql = format!(
            "SELECT g.id FROM games g
             WHERE g.id = ?
               AND g.opponent_type = 'bot'
               AND g.{side_cond}
               AND g.result = ?
               AND (? <= 0 OR g.bot_level = ?)
               AND NOT EXISTS (
                   SELECT 1 FROM tournament_matches tm
                   WHERE tm.game_id = g.id AND tm.id != ?
               )"
        );
        let owns_game: Option<String> = sqlx::query_scalar(&query_sql)
            .bind(gid)
            .bind(&user.id)
            .bind(result)
            .bind(expected_bot_level)
            .bind(expected_bot_level)
            .bind(&match_id)
            .fetch_optional(&state.pool)
            .await?;
        let Some(valid_gid) = owns_game else {
            return Err(AppError::bad_request(
                "INVALID_GAME_LINK",
                "Linked bot game does not match this tournament match",
            ));
        };
        Some(valid_gid)
    };

    let mut tx = state.pool.begin().await?;
    let updated = sqlx::query(
        "UPDATE tournament_matches SET status = 'completed', result = ?, game_id = COALESCE(?, game_id) WHERE id = ? AND status = 'active'",
    )
    .bind(result)
    .bind(validated_game_id.as_deref())
    .bind(&match_id)
    .execute(&mut *tx)
    .await?;

    if updated.rows_affected() == 1 {
        award_match_points(
            &mut *tx,
            &tournament_id,
            white_id.as_deref(),
            black_id.as_deref(),
            result,
        )
        .await?;
    }
    tx.commit().await?;

    let updated_live = {
        let mut map = state.realtime.bot_matches.write().await;
        if let Some(entry) = map.get_mut(&match_id) {
            entry.status = "completed".to_string();
            entry.result = Some(result.to_string());
            entry.updated_at_ms = Utc::now().timestamp_millis();
            Some(entry.clone())
        } else {
            None
        }
    };
    if let Some(live) = updated_live {
        state
            .realtime
            .broadcast_lobby(&ServerWsMessage::TournamentBotState { state: live })
            .await;
    }

    sync_tournament_state_locked(&state.pool, &state.config, &state.realtime, &tournament_id)
        .await?;
    load_tournament_detail(&state.pool, &tournament_id)
        .await
        .map(Json)
}

pub async fn skip_tournament_match(
    State(state): State<AppState>,
    jar: CookieJar,
    Path((tournament_id, match_id)): Path<(String, String)>,
) -> Result<Json<TournamentDetail>, AppError> {
    let (_, user) = require_session_user(&state, &jar).await?;
    let _guard = acquire_tournament_lock(&tournament_id).await;

    let creator_id: Option<String> =
        sqlx::query_scalar("SELECT creator_id FROM tournaments WHERE id = ?")
            .bind(&tournament_id)
            .fetch_optional(&state.pool)
            .await?;
    let Some(creator_id) = creator_id else {
        return Err(AppError::not_found("NOT_FOUND", "Tournament not found"));
    };
    if creator_id != user.id {
        return Err(AppError::forbidden(
            "FORBIDDEN",
            "Only the tournament host can skip a match",
        ));
    }

    sync_tournament_state_locked(&state.pool, &state.config, &state.realtime, &tournament_id)
        .await?;

    let match_game_id: Option<Option<String>> = sqlx::query_scalar(
        "SELECT game_id FROM tournament_matches WHERE id = ? AND tournament_id = ? AND status = 'active'",
    )
    .bind(&match_id)
    .bind(&tournament_id)
    .fetch_optional(&state.pool)
    .await?;

    let Some(linked_game_id) = match_game_id else {
        return Err(AppError::bad_request(
            "INVALID_STATE",
            "Match is not currently active",
        ));
    };

    let updated = sqlx::query(
        "UPDATE tournament_matches SET status = 'completed', result = 'aborted' WHERE id = ? AND tournament_id = ? AND status = 'active'",
    )
    .bind(&match_id)
    .bind(&tournament_id)
    .execute(&state.pool)
    .await?;

    if updated.rows_affected() == 0 {
        return Err(AppError::bad_request(
            "INVALID_STATE",
            "Match is not currently active",
        ));
    }

    if let Some(gid) = linked_game_id {
        let _ = state.realtime.abort_game_if_active(&gid).await;
    }

    let updated_live = {
        let mut map = state.realtime.bot_matches.write().await;
        if let Some(entry) = map.get_mut(&match_id) {
            entry.status = "completed".to_string();
            entry.result = Some("aborted".to_string());
            entry.updated_at_ms = Utc::now().timestamp_millis();
            Some(entry.clone())
        } else {
            None
        }
    };
    if let Some(live) = updated_live {
        state
            .realtime
            .broadcast_lobby(&ServerWsMessage::TournamentBotState { state: live })
            .await;
    }

    sync_tournament_state_locked(&state.pool, &state.config, &state.realtime, &tournament_id)
        .await?;
    load_tournament_detail(&state.pool, &tournament_id)
        .await
        .map(Json)
}

pub async fn delete_tournament(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, AppError> {
    let (_, user) = require_session_user(&state, &jar).await?;
    let _guard = acquire_tournament_lock(&id).await;

    let creator_id: Option<String> =
        sqlx::query_scalar("SELECT creator_id FROM tournaments WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.pool)
            .await?;
    let Some(creator_id) = creator_id else {
        return Err(AppError::not_found("NOT_FOUND", "Tournament not found"));
    };
    if creator_id != user.id {
        return Err(AppError::forbidden(
            "FORBIDDEN",
            "Only the tournament host can delete this tournament",
        ));
    }

    let active_game_ids: Vec<String> = sqlx::query_scalar(
        "SELECT game_id FROM tournament_matches WHERE tournament_id = ? AND status = 'active' AND game_id IS NOT NULL",
    )
    .bind(&id)
    .fetch_all(&state.pool)
    .await?;

    let mut tx = state.pool.begin().await?;
    sqlx::query("DELETE FROM tournament_matches WHERE tournament_id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM tournament_participants WHERE tournament_id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM tournaments WHERE id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    {
        let mut map = state.realtime.bot_matches.write().await;
        map.retain(|_, v| v.tournament_id != id);
    }

    for gid in active_game_ids {
        let _ = state.realtime.abort_game_if_active(&gid).await;
    }

    Ok(Json(serde_json::json!({ "deleted": true })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateBotMatchStateRequest {
    pub fen: String,
    pub last_move: Option<String>,
    pub san_moves: Vec<String>,
    pub white_ms: i64,
    pub black_ms: i64,
    pub turn: String,
    pub status: Option<String>,
    pub result: Option<String>,
}

pub async fn update_bot_match_state(
    State(state): State<AppState>,
    jar: CookieJar,
    Path((tournament_id, match_id)): Path<(String, String)>,
    Json(req): Json<UpdateBotMatchStateRequest>,
) -> Result<Json<BotMatchLiveState>, AppError> {
    let (_, user) = require_session_user(&state, &jar).await?;
    let _guard = acquire_tournament_lock(&tournament_id).await;

    let trimmed_fen = req.fen.trim();
    if trimmed_fen.len() > 160
        || shakmaty::fen::Fen::from_ascii(trimmed_fen.as_bytes()).is_err()
    {
        return Err(AppError::bad_request("INVALID_FEN", "Invalid FEN string"));
    }

    let last_move = match req.last_move {
        Some(mv) => {
            let t = mv.trim();
            if t.is_empty() {
                None
            } else if t.len() <= 10 && t.chars().all(|c| c.is_ascii_alphanumeric()) {
                Some(t.to_string())
            } else {
                return Err(AppError::bad_request("INVALID_INPUT", "Invalid lastMove"));
            }
        }
        None => None,
    };

    if req.san_moves.len() > 500 {
        return Err(AppError::bad_request("TOO_MANY_MOVES", "Too many moves"));
    }
    let san_moves: Vec<String> = req
        .san_moves
        .into_iter()
        .take(400)
        .filter_map(|m| {
            let clean: String = m
                .trim()
                .chars()
                .filter(|c| !c.is_control())
                .take(16)
                .collect();
            (!clean.is_empty()).then_some(clean)
        })
        .collect();

    let validated_result = match req.result.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(r @ ("1-0" | "0-1" | "1/2-1/2" | "*")) => Some(r.to_string()),
        Some(_) => {
            return Err(AppError::bad_request("INVALID_RESULT", "Invalid result"));
        }
    };

    let row: Option<(Option<String>, Option<String>, i64, Option<i64>, String)> = sqlx::query_as(
        "SELECT white_id, black_id, is_bot_match, bot_level, status
         FROM tournament_matches
         WHERE id = ? AND tournament_id = ?",
    )
    .bind(&match_id)
    .bind(&tournament_id)
    .fetch_optional(&state.pool)
    .await?;

    let Some((white_id, black_id, is_bot_match, match_bot_level, match_status)) = row else {
        return Err(AppError::not_found("NOT_FOUND", "Match not found"));
    };
    if is_bot_match == 0 {
        return Err(AppError::bad_request("NOT_BOT_MATCH", "Not a bot match"));
    }
    if white_id.as_deref() != Some(user.id.as_str())
        && black_id.as_deref() != Some(user.id.as_str())
    {
        return Err(AppError::forbidden(
            "FORBIDDEN",
            "You are not a player in this match",
        ));
    }
    if match_status != "active" {
        return Err(AppError::conflict(
            "MATCH_NOT_ACTIVE",
            "This round match is not active",
        ));
    }

    let t_row: Option<(String, i64)> =
        sqlx::query_as("SELECT time_control, bot_level FROM tournaments WHERE id = ?")
            .bind(&tournament_id)
            .fetch_optional(&state.pool)
            .await?;
    let (time_control, default_bot_level) = t_row.unwrap_or_else(|| ("5+0".to_string(), 3));
    let bot_level = match_bot_level.unwrap_or(default_bot_level);
    let bot_name = format!("Stockfish Lv.{}", bot_level);

    let (white_name, black_name) = if white_id.as_deref() == Some(user.id.as_str()) {
        (user.username.clone(), bot_name)
    } else {
        (bot_name, user.username.clone())
    };

    let status = req
        .status
        .filter(|s| s == "active" || s == "completed")
        .unwrap_or_else(|| "active".to_string());

    let live = BotMatchLiveState {
        tournament_id,
        match_id: match_id.clone(),
        white_name,
        black_name,
        time_control,
        bot_level,
        fen: trimmed_fen.to_string(),
        last_move,
        san_moves,
        white_ms: req.white_ms.max(0),
        black_ms: req.black_ms.max(0),
        turn: if req.turn == "b" {
            "b".to_string()
        } else {
            "w".to_string()
        },
        status,
        result: validated_result,
        updated_at_ms: Utc::now().timestamp_millis(),
    };

    {
        let mut map = state.realtime.bot_matches.write().await;
        map.insert(match_id, live.clone());
    }
    state
        .realtime
        .broadcast_lobby(&ServerWsMessage::TournamentBotState {
            state: live.clone(),
        })
        .await;

    Ok(Json(live))
}

pub async fn get_bot_match_state(
    State(state): State<AppState>,
    Path((tournament_id, match_id)): Path<(String, String)>,
) -> Result<Json<BotMatchLiveState>, AppError> {
    let map = state.realtime.bot_matches.read().await;
    let Some(live) = map.get(&match_id).filter(|s| s.tournament_id == tournament_id) else {
        return Err(AppError::not_found(
            "NOT_FOUND",
            "Bot match has not started broadcasting yet",
        ));
    };
    Ok(Json(live.clone()))
}

async fn activate_round_matches(
    pool: &SqlitePool,
    config: &Config,
    realtime: &RealtimeState,
    tournament_id: &str,
    round_number: i64,
) -> Result<(), AppError> {
    let t_row: Option<(String, String, i64, i64)> = sqlx::query_as(
        "SELECT name, time_control, rated, bot_level FROM tournaments WHERE id = ?",
    )
    .bind(tournament_id)
    .fetch_optional(pool)
    .await?;
    let Some((t_name, tc_str, rated_int, default_bot_level)) = t_row else {
        return Ok(());
    };
    let spec = TimeControlSpec::parse(&tc_str).ok_or_else(|| {
        AppError::bad_request("INVALID_TIME_CONTROL", "Unsupported time control")
    })?;
    let rated = rated_int != 0;

    let pending: Vec<(String, Option<String>, Option<String>, i64, Option<i64>)> = sqlx::query_as(
        "SELECT id, white_id, black_id, is_bot_match, bot_level
         FROM tournament_matches
         WHERE tournament_id = ? AND round_number = ? AND status = 'pending'",
    )
    .bind(tournament_id)
    .bind(round_number)
    .fetch_all(pool)
    .await?;

    for (match_id, white_id, black_id, is_bot_match, match_bot_level) in pending {
        if is_bot_match != 0 {
            let effective_bot_level = match_bot_level.unwrap_or(default_bot_level);
            if effective_bot_level <= 0 {
                let human_id = white_id.as_deref().or(black_id.as_deref());
                let mut tx = pool.begin().await?;
                let updated = sqlx::query(
                    "UPDATE tournament_matches SET status = 'completed', result = 'bye' WHERE id = ? AND status = 'pending'",
                )
                .bind(&match_id)
                .execute(&mut *tx)
                .await?;
                if updated.rows_affected() == 1 {
                    if let Some(uid) = human_id {
                        sqlx::query(
                            "UPDATE tournament_participants SET score = score + 1.0 WHERE tournament_id = ? AND user_id = ?",
                        )
                        .bind(tournament_id)
                        .bind(uid)
                        .execute(&mut *tx)
                        .await?;
                    }
                }
                tx.commit().await?;
                continue;
            }

            sqlx::query("UPDATE tournament_matches SET status = 'active' WHERE id = ? AND status = 'pending'")
                .bind(&match_id)
                .execute(pool)
                .await?;
            let (human_id, color) = match (white_id.as_deref(), black_id.as_deref()) {
                (Some(w), _) => (Some(w), "white"),
                (None, Some(b)) => (Some(b), "black"),
                _ => (None, "white"),
            };
            if let Some(uid) = human_id {
                realtime
                    .send_to_user(
                        uid,
                        &ServerWsMessage::TournamentMatchReady {
                            tournament_id: tournament_id.to_string(),
                            tournament_name: t_name.clone(),
                            round_number,
                            match_id: match_id.clone(),
                            is_bot_match: true,
                            game_id: None,
                            bot_level: Some(effective_bot_level),
                            time_control: spec.name.to_string(),
                            player_color: color.to_string(),
                            opponent_name: format!("Stockfish Lv.{}", effective_bot_level),
                        },
                    )
                    .await;
            }
            continue;
        }
        let (Some(w_id), Some(b_id)) = (white_id, black_id) else {
            sqlx::query(
                "UPDATE tournament_matches SET status = 'completed', result = 'aborted' WHERE id = ? AND status = 'pending'",
            )
            .bind(&match_id)
            .execute(pool)
            .await?;
            continue;
        };
        let white_user: Option<UserRow> = sqlx::query_as("SELECT * FROM users WHERE id = ?")
            .bind(&w_id)
            .fetch_optional(pool)
            .await?;
        let black_user: Option<UserRow> = sqlx::query_as("SELECT * FROM users WHERE id = ?")
            .bind(&b_id)
            .fetch_optional(pool)
            .await?;
        let (Some(white_user), Some(black_user)) = (white_user, black_user) else {
            sqlx::query(
                "UPDATE tournament_matches SET status = 'completed', result = 'aborted' WHERE id = ? AND status = 'pending'",
            )
            .bind(&match_id)
            .execute(pool)
            .await?;
            continue;
        };
        let effective_rated = if rated && !spec.is_unlimited {
            crate::rating::can_be_rated(
                pool,
                config,
                &white_user.id,
                &black_user.id,
                spec.category,
            )
            .await?
        } else {
            false
        };
        let game_id = realtime
            .create_live_game(&white_user, &black_user, spec, effective_rated)
            .await?;
        sqlx::query(
            "UPDATE tournament_matches SET status = 'active', game_id = ? WHERE id = ? AND status = 'pending'",
        )
        .bind(&game_id)
        .bind(&match_id)
        .execute(pool)
        .await?;

        for (uid, color, opp_name) in [
            (&white_user.id, "white", &black_user.username),
            (&black_user.id, "black", &white_user.username),
        ] {
            realtime
                .send_to_user(
                    uid,
                    &ServerWsMessage::TournamentMatchReady {
                        tournament_id: tournament_id.to_string(),
                        tournament_name: t_name.clone(),
                        round_number,
                        match_id: match_id.clone(),
                        is_bot_match: false,
                        game_id: Some(game_id.clone()),
                        bot_level: None,
                        time_control: spec.name.to_string(),
                        player_color: color.to_string(),
                        opponent_name: opp_name.clone(),
                    },
                )
                .await;
        }
    }

    Ok(())
}

pub async fn sync_tournament_for_game(
    pool: &SqlitePool,
    config: &Config,
    realtime: &RealtimeState,
    game_id: &str,
) -> Result<(), AppError> {
    let tournament_id: Option<String> = sqlx::query_scalar(
        "SELECT tournament_id FROM tournament_matches WHERE game_id = ? AND status = 'active' LIMIT 1",
    )
    .bind(game_id)
    .fetch_optional(pool)
    .await?;
    if let Some(tid) = tournament_id {
        sync_tournament_state_parts(pool, config, realtime, &tid).await?;
    }
    Ok(())
}

async fn sync_tournament_state_parts(
    pool: &SqlitePool,
    config: &Config,
    realtime: &RealtimeState,
    tournament_id: &str,
) -> Result<(), AppError> {
    let _guard = acquire_tournament_lock(tournament_id).await;
    sync_tournament_state_locked(pool, config, realtime, tournament_id).await
}

async fn sync_tournament_state_locked(
    pool: &SqlitePool,
    config: &Config,
    realtime: &RealtimeState,
    tournament_id: &str,
) -> Result<(), AppError> {
    let t_row: Option<(String, i64, i64)> = sqlx::query_as(
        "SELECT status, current_round, total_rounds FROM tournaments WHERE id = ?",
    )
    .bind(tournament_id)
    .fetch_optional(pool)
    .await?;
    let Some((status, current_round, total_rounds)) = t_row else {
        return Err(AppError::not_found("NOT_FOUND", "Tournament not found"));
    };
    if status != "active" {
        return Ok(());
    }

    // Recover any round matches that are still pending in current_round
    activate_round_matches(pool, config, realtime, tournament_id, current_round).await?;

    // Sync any active human matches whose underlying game has finished
    let active_human: Vec<(String, Option<String>, Option<String>, String)> = sqlx::query_as(
        "SELECT id, white_id, black_id, game_id
         FROM tournament_matches
         WHERE tournament_id = ? AND round_number = ? AND status = 'active' AND is_bot_match = 0 AND game_id IS NOT NULL",
    )
    .bind(tournament_id)
    .bind(current_round)
    .fetch_all(pool)
    .await?;

    for (match_id, white_id, black_id, game_id) in active_human {
        let g_row: Option<(String, Option<String>)> =
            sqlx::query_as("SELECT status, result FROM games WHERE id = ?")
                .bind(&game_id)
                .fetch_optional(pool)
                .await?;
        match g_row {
            Some((g_status, g_result)) if g_status != "active" => {
                let res_str = if g_status == "aborted" {
                    "aborted"
                } else {
                    g_result.as_deref().unwrap_or("1/2-1/2")
                };
                let mut tx = pool.begin().await?;
                let updated = sqlx::query(
                    "UPDATE tournament_matches SET status = 'completed', result = ? WHERE id = ? AND status = 'active'",
                )
                .bind(res_str)
                .bind(&match_id)
                .execute(&mut *tx)
                .await?;

                if updated.rows_affected() == 1 {
                    award_match_points(
                        &mut *tx,
                        tournament_id,
                        white_id.as_deref(),
                        black_id.as_deref(),
                        res_str,
                    )
                    .await?;
                }
                tx.commit().await?;
            }
            None => {
                sqlx::query(
                    "UPDATE tournament_matches SET status = 'completed', result = 'aborted' WHERE id = ? AND status = 'active'",
                )
                .bind(&match_id)
                .execute(pool)
                .await?;
            }
            _ => {}
        }
    }

    // Check if all matches in current_round are completed
    let remaining: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM tournament_matches WHERE tournament_id = ? AND round_number = ? AND status != 'completed'",
    )
    .bind(tournament_id)
    .bind(current_round)
    .fetch_one(pool)
    .await?;

    if remaining == 0 {
        if current_round < total_rounds {
            let next_round = current_round + 1;
            let adv = sqlx::query(
                "UPDATE tournaments SET current_round = ? WHERE id = ? AND current_round = ?",
            )
            .bind(next_round)
            .bind(tournament_id)
            .bind(current_round)
            .execute(pool)
            .await?;
            if adv.rows_affected() == 1 {
                activate_round_matches(pool, config, realtime, tournament_id, next_round).await?;
            }
        } else {
            let now_str = Utc::now().to_rfc3339();
            sqlx::query(
                "UPDATE tournaments SET status = 'completed', ended_at = ? WHERE id = ? AND status = 'active'",
            )
            .bind(&now_str)
            .bind(tournament_id)
            .execute(pool)
            .await?;
        }
    }

    Ok(())
}

async fn award_match_points(
    conn: &mut sqlx::SqliteConnection,
    tournament_id: &str,
    white_id: Option<&str>,
    black_id: Option<&str>,
    result: &str,
) -> Result<(), AppError> {
    if result == "aborted" {
        return Ok(());
    }
    let (w_pts, b_pts) = match result {
        "1-0" => (1.0_f64, 0.0_f64),
        "0-1" => (0.0_f64, 1.0_f64),
        "1/2-1/2" => (0.5_f64, 0.5_f64),
        _ => (0.0_f64, 0.0_f64),
    };

    if let Some(wid) = white_id {
        sqlx::query(
            "UPDATE tournament_participants
             SET score = score + ?, games_played = games_played + 1
             WHERE tournament_id = ? AND user_id = ?",
        )
        .bind(w_pts)
        .bind(tournament_id)
        .bind(wid)
        .execute(&mut *conn)
        .await?;
    }
    if let Some(bid) = black_id {
        sqlx::query(
            "UPDATE tournament_participants
             SET score = score + ?, games_played = games_played + 1
             WHERE tournament_id = ? AND user_id = ?",
        )
        .bind(b_pts)
        .bind(tournament_id)
        .bind(bid)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

async fn load_tournament_detail(
    pool: &SqlitePool,
    id: &str,
) -> Result<TournamentDetail, AppError> {
    let row: Option<TournamentRow> = sqlx::query_as(
        "SELECT t.id, t.name, t.creator_id, u.username AS creator_username,
                t.time_control, t.category, t.rated, t.bot_level, t.status,
                t.current_round, t.total_rounds, t.created_at, t.started_at, t.ended_at,
                (SELECT COUNT(*) FROM tournament_participants tp WHERE tp.tournament_id = t.id) AS participant_count
         FROM tournaments t
         JOIN users u ON u.id = t.creator_id
         WHERE t.id = ?",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;

    let row = row.ok_or_else(|| AppError::not_found("NOT_FOUND", "Tournament not found"))?;

    let participants: Vec<ParticipantRow> = sqlx::query_as(
        "SELECT tp.user_id, u.username, tp.score, tp.games_played, tp.joined_at
         FROM tournament_participants tp
         JOIN users u ON u.id = tp.user_id
         WHERE tp.tournament_id = ?
         ORDER BY tp.score DESC, tp.games_played ASC, u.username ASC",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;

    let matches: Vec<MatchRow> = sqlx::query_as(
        "SELECT tm.id, tm.round_number, tm.white_id, tm.black_id,
                wu.username AS white_username, bu.username AS black_username,
                tm.is_bot_match, tm.bot_level, tm.game_id, tm.status, tm.result
         FROM tournament_matches tm
         LEFT JOIN users wu ON wu.id = tm.white_id
         LEFT JOIN users bu ON bu.id = tm.black_id
         WHERE tm.tournament_id = ?
         ORDER BY tm.round_number ASC, tm.created_at ASC",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;

    Ok(TournamentDetail {
        tournament: row_to_summary(row),
        participants: participants
            .into_iter()
            .map(|p| TournamentParticipant {
                user_id: p.user_id,
                username: p.username,
                score: p.score,
                games_played: p.games_played,
                joined_at: p.joined_at,
            })
            .collect(),
        matches: matches
            .into_iter()
            .map(|m| TournamentMatch {
                id: m.id,
                round_number: m.round_number,
                white_id: m.white_id,
                black_id: m.black_id,
                white_username: m.white_username,
                black_username: m.black_username,
                is_bot_match: m.is_bot_match != 0,
                bot_level: m.bot_level,
                game_id: m.game_id,
                status: m.status,
                result: m.result,
            })
            .collect(),
    })
}

fn row_to_summary(r: TournamentRow) -> TournamentSummary {
    TournamentSummary {
        id: r.id,
        name: r.name,
        creator_id: r.creator_id,
        creator_username: r.creator_username,
        time_control: r.time_control,
        category: r.category,
        rated: r.rated != 0,
        bot_level: r.bot_level,
        status: r.status,
        current_round: r.current_round,
        total_rounds: r.total_rounds,
        participant_count: r.participant_count,
        created_at: r.created_at,
        started_at: r.started_at,
        ended_at: r.ended_at,
    }
}
