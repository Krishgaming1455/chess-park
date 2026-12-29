use std::env;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrustedProxyHeader {
    None,
    CfConnectingIp,
    XForwardedFor,
}

#[derive(Debug, Clone)]
pub struct Config {
    pub app_env: String,
    pub host: String,
    pub port: u16,
    pub public_origin: String,
    pub database_url: String,
    pub trust_proxy_loopback: bool,
    pub trusted_proxy_header: TrustedProxyHeader,
    pub cookie_secure: bool,
    pub session_ttl_days: i64,
    pub max_concurrent_hashes: usize,
    pub max_ws_connections_total: usize,
    pub max_ws_connections_per_ip: usize,
    pub max_active_games_total: usize,
    pub max_active_games_per_user: usize,
    pub max_open_challenges_per_user: usize,
    pub max_spectators_per_game: usize,
    pub max_rated_games_same_pair_per_day: usize,
    pub max_rated_games_same_ip_per_day: usize,
    pub rate_limit_rps: u32,
    pub static_dir: String,
    pub patricia_bin: Option<String>,
    pub edge_tts_bin: Option<String>,
    pub tts_cache_dir: String,
    pub admin_usernames: Vec<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("Invalid {key}: {reason}")]
    Invalid { key: &'static str, reason: String },
}

impl Config {
    pub fn from_env() -> Result<Self, ConfigError> {
        dotenvy::dotenv().ok();

        let app_env = env_str("APP_ENV", "development");
        if app_env != "development" && app_env != "production" {
            return Err(ConfigError::Invalid {
                key: "APP_ENV",
                reason: format!("expected 'development' or 'production', got '{app_env}'"),
            });
        }

        let host = env_str("HOST", "127.0.0.1");
        if host.trim().is_empty() {
            return Err(ConfigError::Invalid {
                key: "HOST",
                reason: "must not be empty".to_string(),
            });
        }

        let port: u16 = env_parse("PORT", 8080)?;
        if port == 0 {
            return Err(ConfigError::Invalid {
                key: "PORT",
                reason: "must be > 0".to_string(),
            });
        }

        let public_hostname = env_str("PUBLIC_HOSTNAME", "http://127.0.0.1:8080");
        let public_origin = normalize_origin(&public_hostname).ok_or_else(|| ConfigError::Invalid {
            key: "PUBLIC_HOSTNAME",
            reason: format!("must be a valid http:// or https:// origin, got '{public_hostname}'"),
        })?;

        let database_url = env_str("DATABASE_URL", "sqlite:./data/chess-park.db?mode=rwc");
        if database_url.trim().is_empty() {
            return Err(ConfigError::Invalid {
                key: "DATABASE_URL",
                reason: "must not be empty".to_string(),
            });
        }

        let trust_proxy_loopback = env_bool("TRUST_PROXY_LOOPBACK", true)?;
        let trusted_proxy_header = match env_str("TRUSTED_PROXY_HEADER", "cf-connecting-ip")
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "none" | "" => TrustedProxyHeader::None,
            "cf-connecting-ip" => TrustedProxyHeader::CfConnectingIp,
            "x-forwarded-for" => TrustedProxyHeader::XForwardedFor,
            other => {
                return Err(ConfigError::Invalid {
                    key: "TRUSTED_PROXY_HEADER",
                    reason: format!(
                        "expected 'none', 'cf-connecting-ip', or 'x-forwarded-for', got '{other}'"
                    ),
                });
            }
        };
        let default_cookie_secure = app_env == "production";
        let cookie_secure = env_bool("COOKIE_SECURE", default_cookie_secure)?;

        let session_ttl_days: i64 = env_parse("SESSION_TTL_DAYS", 180)?;
        if session_ttl_days < 1 {
            return Err(ConfigError::Invalid {
                key: "SESSION_TTL_DAYS",
                reason: "must be >= 1".to_string(),
            });
        }

        let max_concurrent_hashes: usize = env_parse("MAX_CONCURRENT_HASHES", 2)?;
        if max_concurrent_hashes < 1 {
            return Err(ConfigError::Invalid {
                key: "MAX_CONCURRENT_HASHES",
                reason: "must be >= 1".to_string(),
            });
        }

        let max_ws_connections_total: usize = env_parse("MAX_WS_CONNECTIONS_TOTAL", 200)?;
        let max_ws_connections_per_ip: usize = env_parse("MAX_WS_CONNECTIONS_PER_IP", 10)?;
        let max_active_games_total: usize = env_parse("MAX_ACTIVE_GAMES_TOTAL", 100)?;
        let max_active_games_per_user: usize = env_parse("MAX_ACTIVE_GAMES_PER_USER", 2)?;
        let max_open_challenges_per_user: usize = env_parse("MAX_OPEN_CHALLENGES_PER_USER", 3)?;
        let max_spectators_per_game: usize = env_parse("MAX_SPECTATORS_PER_GAME", 50)?;
        let max_rated_games_same_pair_per_day: usize =
            env_parse("MAX_RATED_GAMES_SAME_PAIR_PER_DAY", 5)?;
        let max_rated_games_same_ip_per_day: usize =
            env_parse("MAX_RATED_GAMES_SAME_IP_PER_DAY", 5)?;

        let rate_limit_rps: u32 = env_parse("RATE_LIMIT_RPS", 20)?;
        if rate_limit_rps < 1 {
            return Err(ConfigError::Invalid {
                key: "RATE_LIMIT_RPS",
                reason: "must be >= 1".to_string(),
            });
        }

        let static_dir = env_str("STATIC_DIR", "web/dist");
        let home_dir = env::var("HOME").ok();
        let patricia_bin = {
            let configured = env_str("PATRICIA_BIN", "");
            let home_candidate = home_dir
                .as_deref()
                .map(|h| format!("{h}/Patricia/engine/patricia"));
            if !configured.is_empty() {
                Some(configured)
            } else if std::path::Path::new("/opt/chess-park/engines/patricia").is_file() {
                Some("/opt/chess-park/engines/patricia".to_string())
            } else if let Some(ref p) = home_candidate {
                if std::path::Path::new(p).is_file() {
                    Some(p.clone())
                } else {
                    None
                }
            } else {
                None
            }
        };
        let edge_tts_bin = {
            let configured = env_str("EDGE_TTS_BIN", "");
            let home_candidate = home_dir
                .as_deref()
                .map(|h| format!("{h}/.local/bin/edge-tts"));
            if !configured.is_empty() {
                Some(configured)
            } else if std::path::Path::new("/opt/chess-park/tts-venv/bin/edge-tts").is_file() {
                Some("/opt/chess-park/tts-venv/bin/edge-tts".to_string())
            } else if let Some(ref p) = home_candidate {
                if std::path::Path::new(p).is_file() {
                    Some(p.clone())
                } else {
                    None
                }
            } else {
                None
            }
        };
        let admin_usernames: Vec<String> = env_str("ADMIN_USERNAMES", "")
            .split(',')
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect();
        let tts_cache_dir = {
            let configured = env_str("TTS_CACHE_DIR", "");
            if !configured.is_empty() {
                configured
            } else if database_url.contains("/var/lib/chess-park") {
                "/var/lib/chess-park/tts-cache".to_string()
            } else {
                "./data/tts-cache".to_string()
            }
        };

        Ok(Self {
            app_env,
            host,
            port,
            public_origin,
            database_url,
            trust_proxy_loopback,
            trusted_proxy_header,
            cookie_secure,
            session_ttl_days,
            max_concurrent_hashes,
            max_ws_connections_total,
            max_ws_connections_per_ip,
            max_active_games_total,
            max_active_games_per_user,
            max_open_challenges_per_user,
            max_spectators_per_game,
            max_rated_games_same_pair_per_day,
            max_rated_games_same_ip_per_day,
            rate_limit_rps,
            static_dir,
            patricia_bin,
            edge_tts_bin,
            tts_cache_dir,
            admin_usernames,
        })
    }

    pub fn is_admin_username(&self, username: &str) -> bool {
        let lower = username.trim().to_ascii_lowercase();
        !lower.is_empty() && self.admin_usernames.iter().any(|a| a == &lower)
    }

    pub fn is_development(&self) -> bool {
        self.app_env == "development"
    }

    pub fn allowed_origins(&self) -> Vec<String> {
        let mut origins = vec![self.public_origin.clone()];
        if self.is_development() {
            for dev_origin in ["http://localhost:8080", "http://127.0.0.1:8080"] {
                if !origins.iter().any(|o| o == dev_origin) {
                    origins.push(dev_origin.to_string());
                }
            }
        }
        origins
    }

    /// Sensible default configuration for isolated unit/integration tests.
    pub fn for_test() -> Self {
        Self {
            app_env: "development".to_string(),
            host: "127.0.0.1".to_string(),
            port: 8080,
            public_origin: "http://127.0.0.1:8080".to_string(),
            database_url: "sqlite::memory:".to_string(),
            trust_proxy_loopback: true,
            trusted_proxy_header: TrustedProxyHeader::CfConnectingIp,
            cookie_secure: false,
            session_ttl_days: 180,
            max_concurrent_hashes: 2,
            max_ws_connections_total: 200,
            max_ws_connections_per_ip: 10,
            max_active_games_total: 100,
            max_active_games_per_user: 2,
            max_open_challenges_per_user: 3,
            max_spectators_per_game: 50,
            max_rated_games_same_pair_per_day: 5,
            max_rated_games_same_ip_per_day: 5,
            rate_limit_rps: 20,
            static_dir: "web/dist".to_string(),
            patricia_bin: None,
            edge_tts_bin: None,
            tts_cache_dir: "/tmp/chess-park-tts-cache".to_string(),
            admin_usernames: Vec::new(),
        }
    }
}

fn normalize_origin(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let rest = if let Some(r) = trimmed.strip_prefix("https://") {
        ("https://", r)
    } else if let Some(r) = trimmed.strip_prefix("http://") {
        ("http://", r)
    } else {
        return None;
    };
    let authority = rest.1.split('/').next()?;
    if authority.is_empty() || authority.contains(char::is_whitespace) {
        return None;
    }
    Some(format!("{}{}", rest.0, authority))
}

fn env_str(key: &'static str, default: &str) -> String {
    env::var(key)
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| default.to_string())
}

fn env_parse<T: std::str::FromStr>(key: &'static str, default: T) -> Result<T, ConfigError>
where
    T::Err: std::fmt::Display,
{
    match env::var(key) {
        Ok(val) if !val.trim().is_empty() => val.trim().parse::<T>().map_err(|e| ConfigError::Invalid {
            key,
            reason: format!("failed to parse '{val}': {e}"),
        }),
        _ => Ok(default),
    }
}

fn env_bool(key: &'static str, default: bool) -> Result<bool, ConfigError> {
    match env::var(key) {
        Ok(val) if !val.trim().is_empty() => match val.trim().to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" => Ok(true),
            "false" | "0" | "no" => Ok(false),
            _ => Err(ConfigError::Invalid {
                key,
                reason: format!("expected boolean, got '{val}'"),
            }),
        },
        _ => Ok(default),
    }
}
