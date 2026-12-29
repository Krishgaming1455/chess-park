use crate::{
    auth::session::require_session_user, middleware::client_ip::ClientIp, models::AppError,
    AppState,
};
use axum::{
    extract::{Query, State},
    Json,
};
use axum_extra::extract::cookie::CookieJar;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use shakmaty::{fen::Fen, san::SanPlus, uci::UciMove, CastlingMode, Chess, Color, EnPassantMode, Position};
use sqlx::Row;
use std::{
    collections::HashMap,
    net::IpAddr,
    sync::OnceLock,
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

const MAX_USER_PUZZLES: i64 = 5_000;
const MAX_BATCH_SUBMIT: usize = 50;
const RATE_WINDOW: Duration = Duration::from_secs(60);
const RATE_MAX_REQS: u32 = 20;

static TRAINER_RATE_LIMITS: OnceLock<Mutex<HashMap<IpAddr, (Instant, u32)>>> = OnceLock::new();

async fn check_submit_rate_limit(ip: IpAddr) -> Result<(), AppError> {
    let lock = TRAINER_RATE_LIMITS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = lock.lock().await;
    let now = Instant::now();
    if map.len() > 1024 {
        map.retain(|_, (started, _)| now.duration_since(*started) < RATE_WINDOW);
    }
    let entry = map.entry(ip).or_insert((now, 0));
    if now.duration_since(entry.0) >= RATE_WINDOW {
        *entry = (now, 1);
        return Ok(());
    }
    if entry.1 >= RATE_MAX_REQS {
        return Err(AppError::too_many_requests(
            "RATE_LIMITED",
            "Too many puzzle submissions; please try again shortly",
        ));
    }
    entry.1 += 1;
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContributePuzzleItem {
    pub fen_before: String,
    pub played_uci: String,
    pub best_uci: String,
    pub phase: String,
    pub move_number: i64,
    pub classification: String,
    #[serde(default)]
    pub refutation_line: String,
    pub opp_last_from: Option<String>,
    pub opp_last_to: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContributePuzzlesRequest {
    pub puzzles: Vec<ContributePuzzleItem>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContributePuzzlesResponse {
    pub accepted: usize,
    pub total_count: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListCommunityPuzzlesQuery {
    pub phase: Option<String>,
    pub min_rating: Option<i64>,
    pub max_rating: Option<i64>,
    pub theme: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommunityPuzzleDto {
    pub id: String,
    pub ply: i64,
    pub move_number: i64,
    pub color: String,
    pub phase: String,
    pub fen_before: String,
    pub opp_last_move: Option<[String; 2]>,
    pub played_san: String,
    pub played_uci: String,
    pub best_san: String,
    pub best_uci: String,
    pub classification: String,
    pub refutation_line: String,
    pub rating: i64,
    pub themes: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListCommunityPuzzlesResponse {
    pub total_count: i64,
    pub puzzles: Vec<CommunityPuzzleDto>,
}

fn is_valid_square(sq: &str) -> bool {
    let b = sq.as_bytes();
    b.len() == 2 && (b'a'..=b'h').contains(&b[0]) && (b'1'..=b'8').contains(&b[1])
}

fn sanitize_refutation(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '+' | '#' | '=' | '-'))
        .take(64)
        .collect::<String>()
        .trim()
        .to_string()
}

pub async fn contribute_community_puzzles(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    jar: CookieJar,
    Json(req): Json<ContributePuzzlesRequest>,
) -> Result<Json<ContributePuzzlesResponse>, AppError> {
    let _ = require_session_user(&state, &jar).await?;
    check_submit_rate_limit(ip).await?;
    if req.puzzles.len() > MAX_BATCH_SUBMIT {
        return Err(AppError::bad_request(
            "BATCH_TOO_LARGE",
            "Maximum 50 puzzles per submission",
        ));
    }

    let now_str = Utc::now().to_rfc3339();
    let mut accepted = 0usize;

    for item in &req.puzzles {
        if item.fen_before.len() > 140 || item.played_uci == item.best_uci {
            continue;
        }
        let phase = match item.phase.as_str() {
            "opening" | "middlegame" | "endgame" => item.phase.as_str(),
            _ => continue,
        };
        let classification = match item.classification.as_str() {
            "blunder" | "miss" | "mistake" | "inaccuracy" => item.classification.as_str(),
            _ => continue,
        };
        let Ok(parsed_fen) = item.fen_before.parse::<Fen>() else {
            continue;
        };
        let Ok(pos) = parsed_fen.into_position::<Chess>(CastlingMode::Standard) else {
            continue;
        };
        if pos.is_game_over() {
            continue;
        }
        let color = if pos.turn() == Color::White { "w" } else { "b" };
        let Ok(played_uci_parsed) = item.played_uci.parse::<UciMove>() else {
            continue;
        };
        let Ok(best_uci_parsed) = item.best_uci.parse::<UciMove>() else {
            continue;
        };
        let Ok(played_mv) = played_uci_parsed.to_move(&pos) else {
            continue;
        };
        let Ok(best_mv) = best_uci_parsed.to_move(&pos) else {
            continue;
        };

        let mut p1 = pos.clone();
        let played_san = SanPlus::from_move_and_play_unchecked(&mut p1, played_mv).to_string();
        // A move that delivers checkmate can never be a blunder, miss, mistake, or inaccuracy
        if p1.is_checkmate() {
            continue;
        }
        let mut p2 = pos.clone();
        let best_san = SanPlus::from_move_and_play_unchecked(&mut p2, best_mv).to_string();
        let canonical_fen = Fen::from_position(&pos, EnPassantMode::Legal).to_string();
        let move_number = item.move_number.clamp(1, 300);
        let refutation = sanitize_refutation(&item.refutation_line);
        if let Some(first_tok) = refutation.split_whitespace().next() {
            let Ok(san_plus) = first_tok.parse::<SanPlus>() else {
                continue;
            };
            if san_plus.san.to_move(&p1).is_err() {
                continue;
            }
        }
        let opp_from = item
            .opp_last_from
            .as_deref()
            .filter(|s| is_valid_square(s))
            .map(str::to_string);
        let opp_to = item
            .opp_last_to
            .as_deref()
            .filter(|s| is_valid_square(s))
            .map(str::to_string);

        let res = sqlx::query(
            "INSERT OR IGNORE INTO community_puzzles
             (fen_before, color, phase, move_number, played_san, played_uci, best_san, best_uci, classification, refutation_line, opp_last_from, opp_last_to, created_at, source)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'user')",
        )
        .bind(&canonical_fen)
        .bind(color)
        .bind(phase)
        .bind(move_number)
        .bind(&played_san)
        .bind(&item.played_uci)
        .bind(&best_san)
        .bind(&item.best_uci)
        .bind(classification)
        .bind(&refutation)
        .bind(&opp_from)
        .bind(&opp_to)
        .bind(&now_str)
        .execute(&state.pool)
        .await?;

        if res.rows_affected() > 0 {
            accepted += 1;
        }
    }

    let user_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM community_puzzles WHERE source = 'user'")
            .fetch_one(&state.pool)
            .await?;

    if user_count > MAX_USER_PUZZLES {
        let excess = user_count - MAX_USER_PUZZLES;
        sqlx::query(
            "DELETE FROM community_puzzles WHERE id IN (SELECT id FROM community_puzzles WHERE source = 'user' ORDER BY id ASC LIMIT ?)",
        )
        .bind(excess)
        .execute(&state.pool)
        .await?;
    }

    let final_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_puzzles")
        .fetch_one(&state.pool)
        .await?;

    Ok(Json(ContributePuzzlesResponse {
        accepted,
        total_count: final_count,
    }))
}

pub async fn list_community_puzzles(
    State(state): State<AppState>,
    Query(query): Query<ListCommunityPuzzlesQuery>,
) -> Result<Json<ListCommunityPuzzlesResponse>, AppError> {
    let limit = query.limit.unwrap_or(60).clamp(1, 120);
    let min_rating = query.min_rating.unwrap_or(0).clamp(0, 4000);
    let max_rating = query.max_rating.unwrap_or(4000).clamp(min_rating, 4000);
    let phase_filter = match query.phase.as_deref() {
        Some("opening") => Some("opening"),
        Some("middlegame") => Some("middlegame"),
        Some("endgame") => Some("endgame"),
        _ => None,
    };
    let theme_filter = query
        .theme
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 32 && s.chars().all(|c| c.is_ascii_alphanumeric()))
        .map(|s| format!("%{s}%"));

    let total_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM community_puzzles")
        .fetch_one(&state.pool)
        .await?;

    let (min_id, max_id): (Option<i64>, Option<i64>) =
        sqlx::query_as("SELECT MIN(id), MAX(id) FROM community_puzzles")
            .fetch_one(&state.pool)
            .await?;
    let start_id = match (min_id, max_id) {
        (Some(lo), Some(hi)) if hi > lo => {
            use rand::Rng;
            let span = (hi - lo + 1) as u64;
            lo + (rand::thread_rng().gen::<u64>() % span) as i64
        }
        (Some(lo), _) => lo,
        _ => 0,
    };

    // Fast primary-key range scan from a random ID instead of sorting the entire table with ORDER BY RANDOM()
    let mut rows = fetch_puzzles_from_id(
        &state.pool,
        phase_filter,
        theme_filter.as_deref(),
        min_rating,
        max_rating,
        start_id,
        true,
        limit,
    )
    .await?;

    if (rows.len() as i64) < limit && start_id > min_id.unwrap_or(0) {
        let remaining = limit - rows.len() as i64;
        let mut wrap = fetch_puzzles_from_id(
            &state.pool,
            phase_filter,
            theme_filter.as_deref(),
            min_rating,
            max_rating,
            start_id,
            false,
            remaining,
        )
        .await?;
        rows.append(&mut wrap);
    }

    let puzzles = rows
        .into_iter()
        .map(|row| {
            let row_id: i64 = row.get("id");
            let move_number: i64 = row.get("move_number");
            let color: String = row.get("color");
            let ply = (move_number - 1) * 2 + if color == "b" { 2 } else { 1 };
            let opp_from: Option<String> = row.get("opp_last_from");
            let opp_to: Option<String> = row.get("opp_last_to");
            let opp_last_move = match (opp_from, opp_to) {
                (Some(f), Some(t)) => Some([f, t]),
                _ => None,
            };
            CommunityPuzzleDto {
                id: format!("community-{row_id}"),
                ply,
                move_number,
                color,
                phase: row.get("phase"),
                fen_before: row.get("fen_before"),
                opp_last_move,
                played_san: row.get("played_san"),
                played_uci: row.get("played_uci"),
                best_san: row.get("best_san"),
                best_uci: row.get("best_uci"),
                classification: row.get("classification"),
                refutation_line: row.get("refutation_line"),
                rating: row.get("rating"),
                themes: row.get("themes"),
            }
        })
        .collect();

    Ok(Json(ListCommunityPuzzlesResponse {
        total_count,
        puzzles,
    }))
}

#[allow(clippy::too_many_arguments)]
async fn fetch_puzzles_from_id(
    pool: &sqlx::SqlitePool,
    phase_filter: Option<&str>,
    theme_filter: Option<&str>,
    min_rating: i64,
    max_rating: i64,
    pivot_id: i64,
    gte: bool,
    limit: i64,
) -> Result<Vec<sqlx::sqlite::SqliteRow>, AppError> {
    let op = if gte { ">=" } else { "<" };
    let mut sql = format!(
        "SELECT id, fen_before, color, phase, move_number, played_san, played_uci, best_san, best_uci, classification, refutation_line, opp_last_from, opp_last_to, rating, themes
         FROM community_puzzles
         WHERE id {op} ? AND rating >= ? AND rating <= ?"
    );
    if phase_filter.is_some() {
        sql.push_str(" AND phase = ?");
    }
    if theme_filter.is_some() {
        sql.push_str(" AND themes LIKE ?");
    }
    sql.push_str(" ORDER BY id ASC LIMIT ?");

    let mut q = sqlx::query(&sql)
        .bind(pivot_id)
        .bind(min_rating)
        .bind(max_rating);
    if let Some(ph) = phase_filter {
        q = q.bind(ph);
    }
    if let Some(th) = theme_filter {
        q = q.bind(th);
    }
    let rows = q.bind(limit).fetch_all(pool).await?;
    Ok(rows)
}
