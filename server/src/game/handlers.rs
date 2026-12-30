use crate::{
    auth::session::require_session_user,
    clock::TimeControlSpec,
    game::{
        chess_logic::{build_pgn_with_fen, validate_bot_moves_with_fen},
        manager::{are_accepted_friends, can_view_unshared_bot_game, ChallengeRow, GameRow},
        types::{
            AcceptChallengeResponse, CompletedGameSummary, CreateChallengeRequest, GameDetail,
            PublicProfile, RatingHistoryPoint, SaveBotGameRequest, SaveBotGameResponse,
            ServerWsMessage, ShareGameRequest, ShareGameResponse, TopOpponent,
        },
    },
    models::{AppError, RatingsSummary, UserRow, UserStats},
    AppState,
};
use axum::{
    extract::{DefaultBodyLimit, Path, Query, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use axum_extra::extract::cookie::CookieJar;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Serialize)]
struct NotFoundBody {
    error: NotFoundErr,
}

#[derive(Serialize)]
struct NotFoundErr {
    code: &'static str,
    message: String,
}

fn not_found(msg: impl Into<String>) -> Response {
    (
        StatusCode::NOT_FOUND,
        Json(NotFoundBody {
            error: NotFoundErr {
                code: "NOT_FOUND",
                message: msg.into(),
            },
        }),
    )
        .into_response()
}

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/lobby", get(get_lobby))
        .route("/players/online", get(get_online_players))
        .route("/players/search", get(search_players))
        .route("/challenges", post(create_challenge))
        .route("/challenges/:id", get(get_challenge))
        .route("/challenges/:id", delete(delete_challenge))
        .route("/challenges/:id/accept", post(accept_challenge))
        .route("/games/my-active", get(get_my_active_games))
        .route("/games/search-fen", get(search_games_by_fen))
        .route("/games/:id", get(get_game))
        .route("/games/:id/pgn", get(get_game_pgn))
        .route("/games/:id/share", post(share_game))
        .route(
            "/games/bot",
            post(save_bot_game).layer(DefaultBodyLimit::max(64 * 1024)),
        )
        .route("/users/:username", get(get_public_profile))
}

async fn get_lobby(State(state): State<AppState>) -> Result<Response, AppError> {
    let snapshot = state.realtime.lobby_snapshot().await?;
    Ok((StatusCode::OK, Json(snapshot)).into_response())
}

async fn get_my_active_games(
    State(state): State<AppState>,
    jar: CookieJar,
) -> Result<Response, AppError> {
    let Ok((_, user)) = require_session_user(&state, &jar).await else {
        return Ok((StatusCode::OK, Json(Vec::<crate::game::types::ActiveGameSummary>::new())).into_response());
    };
    let active = state.realtime.my_active_games(&user.id).await;
    Ok((StatusCode::OK, Json(active)).into_response())
}

#[derive(Debug, Deserialize)]
struct PlayerSearchQuery {
    q: Option<String>,
}

async fn get_online_players(State(state): State<AppState>) -> Result<Response, AppError> {
    let players = state.realtime.online_players().await?;
    Ok((StatusCode::OK, Json(players)).into_response())
}

async fn search_players(
    State(state): State<AppState>,
    Query(query): Query<PlayerSearchQuery>,
) -> Result<Response, AppError> {
    let players = state
        .realtime
        .search_players(query.q.as_deref().unwrap_or(""))
        .await?;
    Ok((StatusCode::OK, Json(players)).into_response())
}

async fn create_challenge(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(req): Json<CreateChallengeRequest>,
) -> Result<Response, AppError> {
    let (_session, user) = require_session_user(&state, &jar).await?;
    let summary = state.realtime.create_challenge(&user, req).await?;
    Ok((StatusCode::CREATED, Json(summary)).into_response())
}

async fn get_challenge(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let row: Option<ChallengeRow> = sqlx::query_as("SELECT * FROM challenges WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?;

    let Some(row) = row else {
        return Ok(not_found("Challenge not found"));
    };
    let summary = state.realtime.challenge_summary_from_row(row).await?;
    Ok((StatusCode::OK, Json(summary)).into_response())
}

async fn accept_challenge(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let (_session, user) = require_session_user(&state, &jar).await?;
    let game_id = state.realtime.accept_challenge(&id, &user).await?;
    Ok((StatusCode::OK, Json(AcceptChallengeResponse { game_id })).into_response())
}

async fn delete_challenge(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let (_session, user) = require_session_user(&state, &jar).await?;
    let row: Option<ChallengeRow> = sqlx::query_as("SELECT * FROM challenges WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?;

    let Some(row) = row else {
        return Ok(not_found("Challenge not found"));
    };
    if row.creator_id != user.id && row.target_user_id.as_deref() != Some(&user.id) {
        return Err(AppError::forbidden(
            "FORBIDDEN",
            "Only the challenge creator or recipient can cancel or decline it",
        ));
    }
    if row.status == "open" {
        let updated = sqlx::query(
            "UPDATE challenges SET status = 'cancelled' WHERE id = ? AND status = 'open'",
        )
        .bind(&id)
        .execute(&state.pool)
        .await?;
        if updated.rows_affected() == 1 {
            let removed_msg = ServerWsMessage::LobbyChallengeRemoved {
                challenge_id: id.clone(),
            };
            if let Some(ref tid) = row.target_user_id {
                state.realtime.send_to_user(tid, &removed_msg).await;
                state.realtime.send_to_user(&row.creator_id, &removed_msg).await;
            }
            if row.is_public != 0 {
                state.realtime.broadcast_lobby(&removed_msg).await;
            }
        }
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[derive(Debug, Deserialize)]
struct FenSearchQuery {
    fen: String,
}

async fn search_games_by_fen(
    State(state): State<AppState>,
    jar: CookieJar,
    Query(q): Query<FenSearchQuery>,
) -> Result<Json<Vec<CompletedGameSummary>>, AppError> {
    let placement = q.fen.trim().split(' ').next().unwrap_or("");
    if placement.is_empty()
        || placement.len() > 90
        || !placement.contains('/')
        || placement.contains('%')
        || placement.contains('_')
        || shakmaty::Board::from_ascii_board_fen(placement.as_bytes()).is_err()
    {
        return Err(AppError::bad_request("INVALID_FEN", "Invalid FEN placement"));
    }

    let caller_id = require_session_user(&state, &jar)
        .await
        .ok()
        .map(|(_, u)| u.id);

    let initial_like = format!("{placement} %");
    let moves_like = format!("%\"fen\":\"{placement} %");

    let rows: Vec<GameRow> = sqlx::query_as(
        "SELECT * FROM (
             SELECT * FROM games
             WHERE status IN ('completed', 'aborted')
             ORDER BY COALESCE(ended_at, started_at) DESC
             LIMIT 2000
         ) recent
         WHERE (recent.initial_fen LIKE ? OR recent.moves_json LIKE ?)
         ORDER BY COALESCE(recent.ended_at, recent.started_at) DESC
         LIMIT 25",
    )
    .bind(&initial_like)
    .bind(&moves_like)
    .fetch_all(&state.pool)
    .await?;

    let mut summaries = Vec::with_capacity(rows.len());
    for row in rows {
        let mut summary = state.realtime.completed_summary_from_row(row).await?;
        if summary.opponent_type == "bot" && !summary.is_shared {
            let can_view = can_view_unshared_bot_game(
                &state.pool,
                caller_id.as_deref(),
                summary.white.id.as_deref(),
                summary.black.id.as_deref(),
            )
            .await;
            if !can_view {
                summary.anonymize_bot_player();
            }
        }
        summaries.push(summary);
    }

    Ok(Json(summaries))
}

async fn get_game(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    if let Some(arc) = state.realtime.get_live_game(&id).await {
        let caller_id = require_session_user(&state, &jar)
            .await
            .ok()
            .map(|(_, u)| u.id);
        let g = arc.lock().await;
        if g.status == "active" {
            if let Some(uid) = caller_id.as_deref() {
                if g.white_id.as_deref() == Some(uid) || g.black_id.as_deref() == Some(uid) {
                    return Err(AppError::forbidden(
                        "GAME_IN_PROGRESS",
                        "Cannot review an active game while playing in it",
                    ));
                }
            }
        }
        let mut detail = GameDetail {
            game_id: g.game_id.clone(),
            time_control: g.time_control.clone(),
            category: g.category.clone(),
            rated: g.rated,
            opponent_type: g.opponent_type.clone(),
            bot_level: g.bot_level,
            status: g.status.clone(),
            result: g.result.clone(),
            termination: g.termination.clone(),
            white: g.white.clone(),
            black: g.black.clone(),
            initial_fen: g.initial_fen.clone(),
            final_fen: g.position.fen(),
            pgn: g.pgn.clone(),
            moves: g.moves.clone(),
            white_ms: g.clock.white_ms,
            black_ms: g.clock.black_ms,
            opening_eco: None,
            opening_name: None,
            white_rating_before: g.white_rating_before,
            black_rating_before: g.black_rating_before,
            white_rating_after: g.white_rating_after,
            black_rating_after: g.black_rating_after,
            is_shared: g.is_shared,
            started_at: g.started_at.clone(),
            ended_at: g.ended_at.clone(),
        };
        if detail.opponent_type == "bot" && !detail.is_shared {
            let can_view = can_view_unshared_bot_game(
                &state.pool,
                caller_id.as_deref(),
                g.white_id.as_deref(),
                g.black_id.as_deref(),
            )
            .await;
            if !can_view {
                anonymize_bot_detail(&mut detail);
            }
        }
        return Ok((StatusCode::OK, Json(detail)).into_response());
    }

    match state.realtime.get_game_detail_from_db(&id).await {
        Ok(mut detail) => {
            if detail.opponent_type == "bot" && !detail.is_shared {
                let caller_id = require_session_user(&state, &jar)
                    .await
                    .ok()
                    .map(|(_, u)| u.id);
                let can_view = can_view_unshared_bot_game(
                    &state.pool,
                    caller_id.as_deref(),
                    detail.white.id.as_deref(),
                    detail.black.id.as_deref(),
                )
                .await;
                if !can_view {
                    anonymize_bot_detail(&mut detail);
                }
            }
            Ok((StatusCode::OK, Json(detail)).into_response())
        }
        Err(AppError::Database(sqlx::Error::RowNotFound)) => Ok(not_found("Game not found")),
        Err(err) => Err(err),
    }
}

fn anonymize_bot_detail(detail: &mut GameDetail) {
    detail.anonymize_bot_player();
}

async fn get_game_pgn(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let pgn = if let Some(arc) = state.realtime.get_live_game(&id).await {
        let caller_id = require_session_user(&state, &jar)
            .await
            .ok()
            .map(|(_, u)| u.id);
        let g = arc.lock().await;
        if g.status == "active" {
            if let Some(uid) = caller_id.as_deref() {
                if g.white_id.as_deref() == Some(uid) || g.black_id.as_deref() == Some(uid) {
                    return Err(AppError::forbidden(
                        "GAME_IN_PROGRESS",
                        "Cannot export PGN while playing in an active game",
                    ));
                }
            }
        }
        if g.opponent_type == "bot" && !g.is_shared {
            let can_view = can_view_unshared_bot_game(
                &state.pool,
                caller_id.as_deref(),
                g.white_id.as_deref(),
                g.black_id.as_deref(),
            )
            .await;
            if !can_view {
                let anon_white = !g.white.is_bot.unwrap_or(false);
                let anon_black = !g.black.is_bot.unwrap_or(false);
                crate::game::chess_logic::anonymize_pgn_headers(&g.pgn, anon_white, anon_black)
            } else {
                g.pgn.clone()
            }
        } else {
            g.pgn.clone()
        }
    } else {
        match state.realtime.get_game_detail_from_db(&id).await {
            Ok(mut detail) => {
                if detail.opponent_type == "bot" && !detail.is_shared {
                    let caller_id = require_session_user(&state, &jar)
                        .await
                        .ok()
                        .map(|(_, u)| u.id);
                    let can_view = can_view_unshared_bot_game(
                        &state.pool,
                        caller_id.as_deref(),
                        detail.white.id.as_deref(),
                        detail.black.id.as_deref(),
                    )
                    .await;
                    if !can_view {
                        anonymize_bot_detail(&mut detail);
                    }
                }
                detail.pgn
            }
            Err(AppError::Database(sqlx::Error::RowNotFound)) => {
                return Ok(not_found("Game not found"));
            }
            Err(err) => return Err(err),
        }
    };

    let safe_id: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let disposition = format!("attachment; filename=\"chess-park-{safe_id}.pgn\"");
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/x-chess-pgn; charset=utf-8".to_string()),
            (header::CONTENT_DISPOSITION, disposition),
        ],
        pgn,
    )
        .into_response())
}

async fn save_bot_game(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(req): Json<SaveBotGameRequest>,
) -> Result<Response, AppError> {
    let (_session, user) = require_session_user(&state, &jar).await?;

    if !(1..=10).contains(&req.bot_level) {
        return Err(AppError::bad_request(
            "INVALID_BOT_LEVEL",
            "botLevel must be between 1 and 10",
        ));
    }
    if !matches!(req.player_color.as_str(), "white" | "black") {
        return Err(AppError::bad_request(
            "INVALID_COLOR",
            "playerColor must be 'white' or 'black'",
        ));
    }
    let spec = TimeControlSpec::parse(&req.time_control).ok_or_else(|| {
        AppError::bad_request("INVALID_TIME_CONTROL", "Unsupported time control")
    })?;
    if req.moves.len() > 500 {
        return Err(AppError::bad_request(
            "TOO_MANY_MOVES",
            "Bot game exceeds 500 ply cap",
        ));
    }
    if !matches!(req.result.as_str(), "1-0" | "0-1" | "1/2-1/2" | "*") {
        return Err(AppError::bad_request("INVALID_RESULT", "Invalid result"));
    }
    if !matches!(
        req.termination.as_str(),
        "checkmate"
            | "resignation"
            | "timeout"
            | "stalemate"
            | "insufficient_material"
            | "threefold_repetition"
            | "fifty_move_rule"
            | "draw_agreement"
            | "abandoned"
            | "aborted"
    ) {
        return Err(AppError::bad_request(
            "INVALID_TERMINATION",
            "Invalid termination reason",
        ));
    }

    let (canonical_initial_fen, records, final_fen) =
        validate_bot_moves_with_fen(req.initial_fen.as_deref(), &req.moves, spec.base_ms)
            .map_err(|reason| AppError::bad_request("ILLEGAL_MOVE", reason))?;

    // Verify claimed terminal outcomes against the actual final board position
    if let Ok(final_pos) = crate::game::chess_logic::GamePosition::from_fen(&final_fen) {
        match req.termination.as_str() {
            "checkmate" => {
                if !final_pos.is_checkmate() {
                    return Err(AppError::bad_request(
                        "INVALID_TERMINATION",
                        "Final position is not checkmate",
                    ));
                }
                let expected = match final_pos.turn() {
                    shakmaty::Color::White => "0-1",
                    shakmaty::Color::Black => "1-0",
                };
                if req.result != expected {
                    return Err(AppError::bad_request(
                        "INVALID_RESULT",
                        "Result does not match checkmated side",
                    ));
                }
            }
            "stalemate" => {
                if !final_pos.is_stalemate() {
                    return Err(AppError::bad_request(
                        "INVALID_TERMINATION",
                        "Final position is not stalemate",
                    ));
                }
                if req.result != "1/2-1/2" {
                    return Err(AppError::bad_request(
                        "INVALID_RESULT",
                        "Stalemate must be a draw",
                    ));
                }
            }
            "insufficient_material" => {
                if req.result != "1/2-1/2" {
                    return Err(AppError::bad_request(
                        "INVALID_RESULT",
                        "Insufficient material must be a draw",
                    ));
                }
            }
            _ => {}
        }
    }

    let bot_name = format!("Stockfish Lv.{}", req.bot_level);
    let (white_id, black_id, white_name, black_name) = if req.player_color == "white" {
        (Some(user.id.as_str()), None, user.username.as_str(), bot_name.as_str())
    } else {
        (None, Some(user.id.as_str()), bot_name.as_str(), user.username.as_str())
    };

    let now_str = Utc::now().to_rfc3339();
    let pgn = build_pgn_with_fen(
        white_name,
        black_name,
        &now_str,
        spec.name,
        &req.result,
        &canonical_initial_fen,
        &records,
    );
    let moves_json = serde_json::to_string(&records).unwrap_or_else(|_| "[]".to_string());
    let status = if req.result == "*" {
        "aborted"
    } else {
        "completed"
    };
    let game_id = Uuid::new_v4().to_string();

    let opening_eco = req
        .opening_eco
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(16).collect::<String>());
    let opening_name = req
        .opening_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(128).collect::<String>());

    sqlx::query(
        "INSERT INTO games (
            id, white_id, black_id, opponent_type, bot_level, time_control, category, rated,
            status, result, termination, initial_fen, final_fen, pgn, moves_json,
            white_ms, black_ms, opening_eco, opening_name, started_at, ended_at
         ) VALUES (?, ?, ?, 'bot', ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&game_id)
    .bind(white_id)
    .bind(black_id)
    .bind(req.bot_level)
    .bind(spec.name)
    .bind(spec.category)
    .bind(status)
    .bind(&req.result)
    .bind(&req.termination)
    .bind(&canonical_initial_fen)
    .bind(&final_fen)
    .bind(&pgn)
    .bind(&moves_json)
    .bind(spec.base_ms)
    .bind(spec.base_ms)
    .bind(&opening_eco)
    .bind(&opening_name)
    .bind(&now_str)
    .bind(&now_str)
    .execute(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(SaveBotGameResponse { game_id })).into_response())
}

async fn share_game(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
    body: Option<Json<ShareGameRequest>>,
) -> Result<Response, AppError> {
    let (_session, user) = require_session_user(&state, &jar).await?;
    let shared = body.and_then(|Json(r)| r.shared).unwrap_or(true);

    let row: Option<(Option<String>, Option<String>)> =
        sqlx::query_as("SELECT white_id, black_id FROM games WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.pool)
            .await?;

    let Some((white_id, black_id)) = row else {
        return Ok(not_found("Game not found"));
    };

    if white_id.as_deref() != Some(user.id.as_str())
        && black_id.as_deref() != Some(user.id.as_str())
    {
        return Err(AppError::forbidden(
            "FORBIDDEN",
            "You can only share your own games",
        ));
    }

    sqlx::query("UPDATE games SET is_shared = ? WHERE id = ?")
        .bind(if shared { 1_i64 } else { 0_i64 })
        .bind(&id)
        .execute(&state.pool)
        .await?;

    if let Some(arc) = state.realtime.get_live_game(&id).await {
        arc.lock().await.is_shared = shared;
    }

    Ok((
        StatusCode::OK,
        Json(ShareGameResponse {
            game_id: id,
            is_shared: shared,
        }),
    )
        .into_response())
}

#[derive(FromRow)]
struct RatingHistoryRow {
    game_id: String,
    category: String,
    rating_before: i64,
    rating_after: i64,
    recorded_at: String,
}

#[derive(Debug, Deserialize)]
struct ProfileQuery {
    limit: Option<i64>,
}

async fn get_public_profile(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(username): Path<String>,
    Query(query): Query<ProfileQuery>,
) -> Result<Response, AppError> {
    let user: Option<UserRow> = sqlx::query_as("SELECT * FROM users WHERE username = ?")
        .bind(&username)
        .fetch_optional(&state.pool)
        .await?;

    let Some(user) = user else {
        return Ok(not_found("User not found"));
    };

    let caller_id = require_session_user(&state, &jar)
        .await
        .ok()
        .map(|(_, u)| u.id);
    let is_owner = caller_id.as_deref() == Some(user.id.as_str());
    let is_friend = if is_owner {
        false
    } else if let Some(ref cid) = caller_id {
        are_accepted_friends(&state.pool, cid, &user.id).await
    } else {
        false
    };
    let games_limit = query.limit.unwrap_or(25).clamp(1, 200);

    let game_rows: Vec<GameRow> = if is_owner {
        sqlx::query_as(
            "SELECT * FROM games
             WHERE status IN ('completed', 'aborted') AND (white_id = ? OR black_id = ?)
             ORDER BY COALESCE(ended_at, started_at) DESC LIMIT ?",
        )
        .bind(&user.id)
        .bind(&user.id)
        .bind(games_limit)
        .fetch_all(&state.pool)
        .await?
    } else if is_friend {
        sqlx::query_as(
            "SELECT * FROM games
             WHERE status IN ('completed', 'aborted')
               AND (white_id = ? OR black_id = ?)
               AND (opponent_type = 'bot' OR is_public = 1 OR is_shared = 1)
             ORDER BY COALESCE(ended_at, started_at) DESC LIMIT ?",
        )
        .bind(&user.id)
        .bind(&user.id)
        .bind(games_limit)
        .fetch_all(&state.pool)
        .await?
    } else {
        sqlx::query_as(
            "SELECT * FROM games
             WHERE status IN ('completed', 'aborted')
               AND (white_id = ? OR black_id = ?)
               AND (opponent_type != 'bot' OR is_shared = 1)
               AND (is_public = 1 OR is_shared = 1)
             ORDER BY COALESCE(ended_at, started_at) DESC LIMIT ?",
        )
        .bind(&user.id)
        .bind(&user.id)
        .bind(games_limit)
        .fetch_all(&state.pool)
        .await?
    };

    let mut recent_games = Vec::with_capacity(game_rows.len());
    let mut opp_stats: HashMap<String, TopOpponent> = HashMap::new();

    for row in game_rows {
        let is_white = row.white_id.as_deref() == Some(&user.id);
        let res_str = row.result.clone().unwrap_or_else(|| "*".to_string());
        let summary = state.realtime.completed_summary_from_row(row).await?;

        if summary.opponent_type == "human" && summary.status == "completed" {
            let opp_name = if is_white {
                summary.black.username.clone()
            } else {
                summary.white.username.clone()
            };
            let entry = opp_stats.entry(opp_name.clone()).or_insert(TopOpponent {
                username: opp_name,
                games_played: 0,
                wins: 0,
                losses: 0,
                draws: 0,
            });
            entry.games_played += 1;
            match (is_white, res_str.as_str()) {
                (true, "1-0") | (false, "0-1") => entry.wins += 1,
                (true, "0-1") | (false, "1-0") => entry.losses += 1,
                (_, "1/2-1/2") => entry.draws += 1,
                _ => {}
            }
        }

        recent_games.push(summary);
    }

    let mut top_opponents: Vec<TopOpponent> = opp_stats.into_values().collect();
    top_opponents.sort_by(|a, b| b.games_played.cmp(&a.games_played));
    top_opponents.truncate(10);

    let rh_rows: Vec<RatingHistoryRow> = sqlx::query_as(
        "SELECT game_id, category, rating_before, rating_after, recorded_at
         FROM rating_history WHERE user_id = ? ORDER BY recorded_at ASC LIMIT 200",
    )
    .bind(&user.id)
    .fetch_all(&state.pool)
    .await?;

    let rating_history = rh_rows
        .into_iter()
        .map(|r| RatingHistoryPoint {
            game_id: r.game_id,
            category: r.category,
            rating_before: r.rating_before,
            rating_after: r.rating_after,
            recorded_at: r.recorded_at,
        })
        .collect();

    let profile = PublicProfile {
        id: user.id,
        username: user.username,
        is_claimed: user.is_claimed != 0,
        ratings: RatingsSummary {
            bullet: user.rating_bullet,
            blitz: user.rating_blitz,
            rapid: user.rating_rapid,
        },
        peaks: RatingsSummary {
            bullet: user.peak_bullet,
            blitz: user.peak_blitz,
            rapid: user.peak_rapid,
        },
        stats: UserStats {
            games_played: user.games_played,
            wins: user.wins,
            losses: user.losses,
            draws: user.draws,
        },
        created_at: user.created_at,
        recent_games,
        rating_history,
        top_opponents,
    };

    Ok((StatusCode::OK, Json(profile)).into_response())
}
