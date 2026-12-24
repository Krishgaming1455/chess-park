use crate::{
    config::Config,
    models::{AppError, UserRow},
};
use chrono::{Duration, Utc};
use sqlx::SqlitePool;

/// Pluggable rating calculation interface so Elo can be swapped for Glicko-2 in the future.
pub trait RatingCalculator: Send + Sync {
    fn calculate(
        &self,
        white_rating: i64,
        black_rating: i64,
        white_games: i64,
        black_games: i64,
        result: &str,
    ) -> (i64, i64);
}

/// Standard Elo rating calculator.
///
/// Formula:
/// - Expected score: `E_a = 1 / (1 + 10^((R_b - R_a) / 400))`
/// - K-factor: `32` for provisional accounts (`games_played < 30`), `20` for established accounts (`>= 30`)
/// - New rating: `R'_a = max(100, round(R_a + K * (S_a - E_a)))` where `S_a` is `1.0` (win), `0.5` (draw), `0.0` (loss)
#[derive(Debug, Default, Clone, Copy)]
pub struct EloCalculator;

impl RatingCalculator for EloCalculator {
    fn calculate(
        &self,
        white_rating: i64,
        black_rating: i64,
        white_games: i64,
        black_games: i64,
        result: &str,
    ) -> (i64, i64) {
        let (s_white, s_black) = match result {
            "1-0" => (1.0, 0.0),
            "0-1" => (0.0, 1.0),
            "1/2-1/2" => (0.5, 0.5),
            _ => return (white_rating, black_rating),
        };

        let k_white = if white_games < 30 { 32.0 } else { 20.0 };
        let k_black = if black_games < 30 { 32.0 } else { 20.0 };

        let e_white = 1.0 / (1.0 + 10_f64.powf((black_rating - white_rating) as f64 / 400.0));
        let e_black = 1.0 - e_white;

        let new_white = (white_rating as f64 + k_white * (s_white - e_white))
            .round()
            .max(100.0) as i64;
        let new_black = (black_rating as f64 + k_black * (s_black - e_black))
            .round()
            .max(100.0) as i64;

        (new_white, new_black)
    }
}

pub fn calculate_elo(
    white_rating: i64,
    black_rating: i64,
    white_games: i64,
    black_games: i64,
    result: &str,
) -> (i64, i64) {
    EloCalculator.calculate(white_rating, black_rating, white_games, black_games, result)
}

pub fn rating_for_category(user: &UserRow, category: &str) -> i64 {
    match category {
        "bullet" => user.rating_bullet,
        "blitz" => user.rating_blitz,
        "rapid" => user.rating_rapid,
        _ => user.rating_blitz,
    }
}

pub async fn can_be_rated(
    pool: &SqlitePool,
    config: &Config,
    white_id: &str,
    black_id: &str,
    category: &str,
) -> Result<bool, AppError> {
    if category == "unlimited" {
        return Ok(false);
    }

    let cutoff = (Utc::now() - Duration::hours(24)).to_rfc3339();

    let pair_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM games
         WHERE rated = 1 AND opponent_type = 'human' AND started_at >= ?
         AND ((white_id = ? AND black_id = ?) OR (white_id = ? AND black_id = ?))",
    )
    .bind(&cutoff)
    .bind(white_id)
    .bind(black_id)
    .bind(black_id)
    .bind(white_id)
    .fetch_one(pool)
    .await?;

    if pair_count as usize >= config.max_rated_games_same_pair_per_day {
        return Ok(false);
    }

    let white_ip: Option<String> =
        sqlx::query_scalar("SELECT COALESCE(last_ip, created_ip) FROM users WHERE id = ?")
            .bind(white_id)
            .fetch_optional(pool)
            .await?
            .flatten();

    let black_ip: Option<String> =
        sqlx::query_scalar("SELECT COALESCE(last_ip, created_ip) FROM users WHERE id = ?")
            .bind(black_id)
            .fetch_optional(pool)
            .await?
            .flatten();

    if let (Some(wip), Some(bip)) = (white_ip, black_ip) {
        if wip == bip {
            let ip_count: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM games g
                 JOIN users uw ON uw.id = g.white_id
                 JOIN users ub ON ub.id = g.black_id
                 WHERE g.rated = 1 AND g.opponent_type = 'human' AND g.started_at >= ?
                 AND COALESCE(uw.last_ip, uw.created_ip) = ?
                 AND COALESCE(ub.last_ip, ub.created_ip) = ?",
            )
            .bind(&cutoff)
            .bind(&wip)
            .bind(&bip)
            .fetch_one(pool)
            .await?;

            if ip_count as usize >= config.max_rated_games_same_ip_per_day {
                return Ok(false);
            }
        }
    }

    Ok(true)
}

pub async fn apply_game_outcome(
    conn: &mut sqlx::SqliteConnection,
    game_id: &str,
    white_id: Option<&str>,
    black_id: Option<&str>,
    category: &str,
    rated: bool,
    result: &str,
    moves_len: usize,
) -> Result<(Option<i64>, Option<i64>), AppError> {
    if result == "*" {
        return Ok((None, None));
    }

    let (Some(wid), Some(bid)) = (white_id, black_id) else {
        return Ok((None, None));
    };

    let white: UserRow = sqlx::query_as("SELECT * FROM users WHERE id = ?")
        .bind(wid)
        .fetch_one(&mut *conn)
        .await?;
    let black: UserRow = sqlx::query_as("SELECT * FROM users WHERE id = ?")
        .bind(bid)
        .fetch_one(&mut *conn)
        .await?;

    let (w_win, w_loss, w_draw, b_win, b_loss, b_draw) = match result {
        "1-0" => (1_i64, 0_i64, 0_i64, 0_i64, 1_i64, 0_i64),
        "0-1" => (0, 1, 0, 1, 0, 0),
        "1/2-1/2" => (0, 0, 1, 0, 0, 1),
        _ => (0, 0, 0, 0, 0, 0),
    };

    let effective_rated = rated && category != "unlimited" && moves_len >= 2;
    let now_str = Utc::now().to_rfc3339();

    if effective_rated {
        let w_before = rating_for_category(&white, category);
        let b_before = rating_for_category(&black, category);
        let (w_after, b_after) =
            calculate_elo(w_before, b_before, white.games_played, black.games_played, result);

        update_user_with_rating(&mut *conn, wid, category, w_after, w_win, w_loss, w_draw).await?;
        update_user_with_rating(&mut *conn, bid, category, b_after, b_win, b_loss, b_draw).await?;

        sqlx::query(
            "INSERT INTO rating_history (user_id, game_id, category, rating_before, rating_after, recorded_at)
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(wid)
        .bind(game_id)
        .bind(category)
        .bind(w_before)
        .bind(w_after)
        .bind(&now_str)
        .execute(&mut *conn)
        .await?;

        sqlx::query(
            "INSERT INTO rating_history (user_id, game_id, category, rating_before, rating_after, recorded_at)
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(bid)
        .bind(game_id)
        .bind(category)
        .bind(b_before)
        .bind(b_after)
        .bind(&now_str)
        .execute(&mut *conn)
        .await?;

        Ok((Some(w_after), Some(b_after)))
    } else {
        sqlx::query(
            "UPDATE users SET games_played = games_played + 1, wins = wins + ?, losses = losses + ?, draws = draws + ? WHERE id = ?",
        )
        .bind(w_win)
        .bind(w_loss)
        .bind(w_draw)
        .bind(wid)
        .execute(&mut *conn)
        .await?;

        sqlx::query(
            "UPDATE users SET games_played = games_played + 1, wins = wins + ?, losses = losses + ?, draws = draws + ? WHERE id = ?",
        )
        .bind(b_win)
        .bind(b_loss)
        .bind(b_draw)
        .bind(bid)
        .execute(&mut *conn)
        .await?;

        Ok((None, None))
    }
}

async fn update_user_with_rating(
    conn: &mut sqlx::SqliteConnection,
    user_id: &str,
    category: &str,
    new_rating: i64,
    win: i64,
    loss: i64,
    draw: i64,
) -> Result<(), AppError> {
    let sql = match category {
        "bullet" => {
            "UPDATE users SET rating_bullet = ?, peak_bullet = MAX(peak_bullet, ?),
             games_played = games_played + 1, wins = wins + ?, losses = losses + ?, draws = draws + ? WHERE id = ?"
        }
        "blitz" => {
            "UPDATE users SET rating_blitz = ?, peak_blitz = MAX(peak_blitz, ?),
             games_played = games_played + 1, wins = wins + ?, losses = losses + ?, draws = draws + ? WHERE id = ?"
        }
        "rapid" => {
            "UPDATE users SET rating_rapid = ?, peak_rapid = MAX(peak_rapid, ?),
             games_played = games_played + 1, wins = wins + ?, losses = losses + ?, draws = draws + ? WHERE id = ?"
        }
        _ => return Ok(()),
    };

    sqlx::query(sql)
        .bind(new_rating)
        .bind(new_rating)
        .bind(win)
        .bind(loss)
        .bind(draw)
        .bind(user_id)
        .execute(&mut *conn)
        .await?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_ratings_win_gives_plus_16_provisional() {
        let (w, b) = calculate_elo(1200, 1200, 0, 0, "1-0");
        assert_eq!(w, 1216);
        assert_eq!(b, 1184);
    }

    #[test]
    fn equal_ratings_draw_keeps_rating() {
        let (w, b) = calculate_elo(1200, 1200, 10, 10, "1/2-1/2");
        assert_eq!(w, 1200);
        assert_eq!(b, 1200);
    }
}
