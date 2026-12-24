pub mod auth;
pub mod clock;
pub mod config;
pub mod database;
pub mod game;
pub mod middleware;
pub mod models;
pub mod rating;
pub mod routes;
pub mod websocket;

use config::Config;
use sqlx::SqlitePool;
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::Semaphore;

#[derive(Clone)]
pub struct AppState {
    pub config: Config,
    pub pool: SqlitePool,
    pub hash_semaphore: Arc<Semaphore>,
    pub started_at: Instant,
    pub realtime: crate::game::RealtimeState,
}

impl AppState {
    pub fn new(config: Config, pool: SqlitePool) -> Self {
        let hash_semaphore = Arc::new(Semaphore::new(config.max_concurrent_hashes));
        let realtime = crate::game::RealtimeState::new(config.clone(), pool.clone());
        Self {
            config,
            pool,
            hash_semaphore,
            started_at: Instant::now(),
            realtime,
        }
    }
}
