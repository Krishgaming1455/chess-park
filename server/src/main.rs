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
        let (Some(username), Some(new_password)) = (args.get(2), args.get(3)) else {
            eprintln!("Usage: chess-park-server --reset-password <username> <new_password>");
            std::process::exit(2);
        };
        if new_password.len() < 8 || new_password.len() > 128 {
            eprintln!("Password must be between 8 and 128 characters.");
            std::process::exit(2);
        }
        let config = Config::from_env()?;
        let pool = init_pool(&config.database_url).await?;
        let sem = Arc::new(Semaphore::new(2));
        let hash = hash_password(&sem, new_password.clone()).await?;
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
        println!("Password updated for '{username}'.");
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
