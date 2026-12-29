use chess_park_server::{
    auth::password::hash_password, config::Config, database::init_pool, routes::build_router,
    AppState,
};
use std::{net::SocketAddr, sync::Arc};
use tokio::sync::Semaphore;
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt, EnvFilter};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--list-claimed") {
        let config = Config::from_env()?;
        let pool = init_pool(&config.database_url).await?;
        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT username, created_at FROM users WHERE is_claimed = 1 ORDER BY username COLLATE NOCASE ASC",
        )
        .fetch_all(&pool)
        .await?;
        if rows.is_empty() {
            println!("No claimed accounts found.");
        } else {
            println!("Claimed accounts ({}):", rows.len());
            for (username, created_at) in rows {
                println!("  {username}  (created: {created_at})");
            }
        }
        return Ok(());
    }

    if args.get(1).map(String::as_str) == Some("--reset-password") {
        let Some(username) = args.get(2) else {
            eprintln!("Usage: chess-park-server --reset-password <username> [new_password (or pass via stdin)]");
            std::process::exit(2);
        };
        let new_password = match args.get(3) {
            Some(pw) => pw.clone(),
            None => {
                use std::io::Write;
                eprint!("New password for '{username}': ");
                let _ = std::io::stderr().flush();
                let mut line = String::new();
                std::io::stdin().read_line(&mut line)?;
                line.trim_end_matches(&['\r', '\n'][..]).to_string()
            }
        };
        if new_password.len() < 8 || new_password.len() > 128 {
            eprintln!("Password must be between 8 and 128 characters.");
            std::process::exit(2);
        }
        let config = Config::from_env()?;
        let pool = init_pool(&config.database_url).await?;
        let sem = Arc::new(Semaphore::new(2));
        let hash = hash_password(&sem, new_password).await?;
        let res = sqlx::query(
            "UPDATE users SET password_hash = ?, is_claimed = 1 WHERE username = ?",
        )
        .bind(&hash)
        .bind(username)
        .execute(&pool)
        .await?;
        if res.rows_affected() == 0 {
            eprintln!("User '{username}' not found.");
            std::process::exit(1);
        }
        sqlx::query(
            "DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = ?)",
        )
        .bind(username)
        .execute(&pool)
        .await?;
        println!("Password updated and all existing sessions revoked for '{username}'.");
        return Ok(());
    }

    if args.get(1).map(String::as_str) == Some("--import-puzzles") {
        let Some(csv_path) = args.get(2) else {
            eprintln!("Usage: chess-park-server --import-puzzles <lichess_db_puzzle.csv> [max_count]");
            std::process::exit(2);
        };
        let max_count: usize = args
            .get(3)
            .and_then(|s| s.parse().ok())
            .unwrap_or(150_000)
            .clamp(1, 250_000);
        let config = Config::from_env()?;
        let pool = init_pool(&config.database_url).await?;
        import_lichess_puzzles_csv(&pool, csv_path, max_count).await?;
        return Ok(());
    }

    let config = Config::from_env()?;

    tracing_subscriber::registry()
        .with(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,chess_park_server=debug")),
        )
        .with(tracing_subscriber::fmt::layer())
        .init();

    let pool = init_pool(&config.database_url).await?;
    let addr: SocketAddr = format!("{}:{}", config.host, config.port).parse()?;
    let state = AppState::new(config, pool);
    state.realtime.restore_active_games().await?;
    let app = build_router(state);

    tracing::info!(%addr, "starting chess-park-server");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await?;

    Ok(())
}

async fn import_lichess_puzzles_csv(
    pool: &sqlx::SqlitePool,
    csv_path: &str,
    max_count: usize,
) -> Result<(), Box<dyn std::error::Error>> {
    use chrono::Utc;
    use shakmaty::{fen::Fen, san::SanPlus, uci::UciMove, CastlingMode, Chess, Color, EnPassantMode, Position};
    use std::io::{BufRead, BufReader};

    let file = std::fs::File::open(csv_path)?;
    let reader = BufReader::new(file);
    let now_str = Utc::now().to_rfc3339();
    let mut tx = pool.begin().await?;
    let mut inserted = 0usize;
    let mut batch = 0usize;

    for (line_idx, line_res) in reader.lines().enumerate() {
        if inserted >= max_count {
            break;
        }
        let line = line_res?;
        if line_idx == 0 && line.starts_with("PuzzleId,") {
            continue;
        }
        let cols: Vec<&str> = line.split(',').collect();
        if cols.len() < 8 {
            continue;
        }
        let fen_raw = cols[1];
        let moves: Vec<&str> = cols[2].split_whitespace().collect();
        let rating: i64 = cols[3].parse().unwrap_or(1200);
        let themes = cols[7].trim();
        if moves.len() < 2 {
            continue;
        }
        let Ok(parsed_fen) = fen_raw.parse::<Fen>() else {
            continue;
        };
        let Ok(mut pos) = parsed_fen.into_position::<Chess>(CastlingMode::Standard) else {
            continue;
        };
        let Ok(opp_uci) = moves[0].parse::<UciMove>() else {
            continue;
        };
        let Ok(opp_mv) = opp_uci.to_move(&pos) else {
            continue;
        };
        pos.play_unchecked(opp_mv);
        let color = if pos.turn() == Color::White { "w" } else { "b" };
        let Ok(best_uci) = moves[1].parse::<UciMove>() else {
            continue;
        };
        let Ok(best_mv) = best_uci.to_move(&pos) else {
            continue;
        };
        let mut p_copy = pos.clone();
        let best_san = SanPlus::from_move_and_play_unchecked(&mut p_copy, best_mv).to_string();
        let canonical_fen = Fen::from_position(&pos, EnPassantMode::Legal).to_string();
        let phase = if themes.contains("opening") {
            "opening"
        } else if themes.contains("endgame") {
            "endgame"
        } else {
            "middlegame"
        };
        let opp_from = if moves[0].len() >= 4 { Some(&moves[0][0..2]) } else { None };
        let opp_to = if moves[0].len() >= 4 { Some(&moves[0][2..4]) } else { None };
        let res = sqlx::query(
            "INSERT OR IGNORE INTO community_puzzles
             (fen_before, color, phase, move_number, played_san, played_uci, best_san, best_uci, classification, refutation_line, opp_last_from, opp_last_to, created_at, rating, themes, source)
             VALUES (?, ?, ?, 1, '?', '?', ?, ?, 'blunder', '', ?, ?, ?, ?, ?, 'imported')",
        )
        .bind(&canonical_fen)
        .bind(color)
        .bind(phase)
        .bind(&best_san)
        .bind(moves[1])
        .bind(opp_from)
        .bind(opp_to)
        .bind(&now_str)
        .bind(rating)
        .bind(themes)
        .execute(&mut *tx)
        .await?;

        if res.rows_affected() > 0 {
            inserted += 1;
            batch += 1;
            if batch >= 2000 {
                tx.commit().await?;
                tx = pool.begin().await?;
                batch = 0;
                println!("Imported {inserted} puzzles...");
            }
        }
    }
    tx.commit().await?;
    println!("Done! Imported {inserted} rated puzzles from '{csv_path}'.");
    Ok(())
}
