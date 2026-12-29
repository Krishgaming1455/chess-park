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
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Arc;
use std::time::Instant;
use tokio::sync::{Mutex, Semaphore};

#[derive(Clone)]
pub struct AppState {
    pub config: Config,
    pub pool: SqlitePool,
    pub hash_semaphore: Arc<Semaphore>,
    pub patricia_rate_limits: Arc<Mutex<HashMap<IpAddr, (Instant, u32)>>>,
    pub handoff_rate_limits: Arc<Mutex<HashMap<(IpAddr, bool), (Instant, u32)>>>,
    pub started_at: Instant,
    pub realtime: crate::game::RealtimeState,
}

impl AppState {
    pub fn new(config: Config, pool: SqlitePool) -> Self {
        let hash_semaphore = Arc::new(Semaphore::new(config.max_concurrent_hashes));
        let patricia_rate_limits = Arc::new(Mutex::new(HashMap::new()));
        let handoff_rate_limits = Arc::new(Mutex::new(HashMap::new()));
        let realtime = crate::game::RealtimeState::new(config.clone(), pool.clone());
        Self {
            config,
            pool,
            hash_semaphore,
            patricia_rate_limits,
            handoff_rate_limits,
            started_at: Instant::now(),
            realtime,
        }
    }
}
