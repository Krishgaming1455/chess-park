use crate::{
    auth::password::{hash_password, verify_password},
    config::Config,
    models::{AppError, SessionRow, UserProfile, UserRow},
    AppState,
};
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use chrono::{DateTime, Duration, Utc};
use rand::{rngs::OsRng, Rng, RngCore};
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::{FromRow, SqlitePool};
use std::net::IpAddr;
use std::time::{Duration as StdDuration, Instant};
use uuid::Uuid;

pub const SESSION_COOKIE_NAME: &str = "cp_session";
const TOKEN_ROTATION_HOURS: i64 = 24;
const PREV_TOKEN_GRACE_MINUTES: i64 = 5;
static DUMMY_ARGON2_HASH: tokio::sync::OnceCell<String> = tokio::sync::OnceCell::const_new();

async fn dummy_argon2_hash(state: &AppState) -> String {
    DUMMY_ARGON2_HASH
        .get_or_init(|| async {
            let random_secret = generate_raw_token();
            hash_password(&state.hash_semaphore, random_secret)
                .await
                .unwrap_or_default()
        })
        .await
        .clone()
}

const GUEST_RATE_WINDOW: StdDuration = StdDuration::from_secs(60);
const GUEST_RATE_MAX: u32 = 30;
const LOGIN_RATE_WINDOW: StdDuration = StdDuration::from_secs(60);
const LOGIN_RATE_MAX_IP: u32 = 15;
const LOGIN_RATE_MAX_IP_USER: u32 = 8;

async fn check_bucket_limit(
    lock: &std::sync::OnceLock<tokio::sync::Mutex<std::collections::HashMap<String, (Instant, u32)>>>,
    key: String,
    window: StdDuration,
    max_reqs: u32,
    err_msg: &'static str,
) -> Result<(), AppError> {
    let mutex = lock.get_or_init(|| tokio::sync::Mutex::new(std::collections::HashMap::new()));
    let mut map = mutex.lock().await;
    let now = Instant::now();
    if map.len() > 2048 {
        map.retain(|_, (started, _)| now.duration_since(*started) < window);
    }
    let entry = map.entry(key).or_insert((now, 0));
    if now.duration_since(entry.0) >= window {
        *entry = (now, 1);
        return Ok(());
    }
    if entry.1 >= max_reqs {
        return Err(AppError::too_many_requests("RATE_LIMITED", err_msg));
    }
    entry.1 += 1;
    Ok(())
}

static GUEST_LIMITS: std::sync::OnceLock<
    tokio::sync::Mutex<std::collections::HashMap<String, (Instant, u32)>>,
> = std::sync::OnceLock::new();
static LOGIN_LIMITS: std::sync::OnceLock<
    tokio::sync::Mutex<std::collections::HashMap<String, (Instant, u32)>>,
> = std::sync::OnceLock::new();

const ADJECTIVES: &[&str] = &[
    "Swift", "Bold", "Calm", "Keen", "Wise", "Brave", "Sharp", "Noble", "Quick", "Quiet",
    "Clever", "Bright", "Steady", "Silver", "Golden", "Iron", "Grand", "Royal", "Agile", "Clear",
];

const NOUNS: &[&str] = &[
    "Knight", "Bishop", "Rook", "Queen", "King", "Pawn", "Gambit", "Castle", "Tempo", "Fork",
    "Pin", "Skewer", "Check", "Mate", "File", "Rank", "Square", "Opening", "Endgame", "Master",
];

const BLOCKED_SUBSTRINGS: &[&str] = &[
    "admin", "moderator", "system", "support", "chesspark", "fuck", "shit", "bitch", "cunt",
    "nigger", "nigga", "faggot", "retard", "hitler", "nazi",
];

pub fn generate_raw_token() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

pub fn hash_token(raw_token: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(raw_token.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn build_session_cookie(raw_token: String, config: &Config) -> Cookie<'static> {
    let max_age_secs = config.session_ttl_days * 86_400;
    Cookie::build((SESSION_COOKIE_NAME, raw_token))
        .path("/")
        .http_only(true)
        .same_site(SameSite::Lax)
        .secure(config.cookie_secure)
        .max_age(time::Duration::seconds(max_age_secs))
        .build()
}

pub fn build_clear_cookie(config: &Config) -> Cookie<'static> {
    Cookie::build((SESSION_COOKIE_NAME, ""))
        .path("/")
        .http_only(true)
        .same_site(SameSite::Lax)
        .secure(config.cookie_secure)
        .max_age(time::Duration::seconds(0))
        .build()
}

fn generate_guest_username() -> String {
    let mut rng = OsRng;
    let adj = ADJECTIVES[rng.gen_range(0..ADJECTIVES.len())];
    let noun = NOUNS[rng.gen_range(0..NOUNS.len())];
    let num: u16 = rng.gen_range(10..1000);
    format!("{adj}{noun}{num}")
}

pub fn validate_username(username: &str) -> Result<(), AppError> {
    if username.len() < 3 || username.len() > 20 {
        return Err(AppError::bad_request(
            "INVALID_USERNAME",
            "Username must be between 3 and 20 characters",
        ));
    }
    if !username
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-' || b == b'.')
        || username.contains("..")
    {
        return Err(AppError::bad_request(
            "INVALID_USERNAME",
            "Username may only contain letters, numbers, '.', '_' and '-' (no '..')",
        ));
    }
    let lower = username.to_ascii_lowercase();
    if BLOCKED_SUBSTRINGS.iter().any(|bad| lower.contains(bad)) {
        return Err(AppError::bad_request(
            "INVALID_USERNAME",
            "Username contains a reserved or disallowed word",
        ));
    }
    Ok(())
}

pub async fn get_or_create_guest(
    state: &AppState,
    jar: CookieJar,
    client_ip: IpAddr,
    user_agent: Option<&str>,
) -> Result<(UserRow, CookieJar), AppError> {
    let now = Utc::now();
    let now_str = now.to_rfc3339();
    let ip_str = client_ip.to_string();

    if let Some(cookie) = jar.get(SESSION_COOKIE_NAME) {
        let token_hash = hash_token(cookie.value());
        if let Some((session, user)) = find_valid_session(&state.pool, &token_hash, now).await? {
            let new_expires = (now + Duration::days(state.config.session_ttl_days)).to_rfc3339();
            let needs_rotation = DateTime::parse_from_rfc3339(&session.rotated_at)
                .map(|dt| now.signed_duration_since(dt.with_timezone(&Utc)) >= Duration::hours(TOKEN_ROTATION_HOURS))
                .unwrap_or(true);

            let updated_jar = if needs_rotation {
                let new_raw = generate_raw_token();
                let new_hash = hash_token(&new_raw);
                let prev_expires = (now + Duration::minutes(PREV_TOKEN_GRACE_MINUTES)).to_rfc3339();
                // Atomic CAS: only one concurrent request rotates the token; old token stays valid for 5m grace
                let res = sqlx::query(
                    "UPDATE sessions
                     SET prev_token_hash = token_hash, prev_token_expires_at = ?, token_hash = ?, rotated_at = ?, expires_at = ?, last_used_at = ?
                     WHERE id = ? AND token_hash = ?",
                )
                .bind(&prev_expires)
                .bind(&new_hash)
                .bind(&now_str)
                .bind(&new_expires)
                .bind(&now_str)
                .bind(&session.id)
                .bind(&token_hash)
                .execute(&state.pool)
                .await?;
                if res.rows_affected() == 1 {
                    jar.add(build_session_cookie(new_raw, &state.config))
                } else {
                    jar
                }
            } else {
                sqlx::query("UPDATE sessions SET expires_at = ?, last_used_at = ? WHERE id = ?")
                    .bind(&new_expires)
                    .bind(&now_str)
                    .bind(&session.id)
                    .execute(&state.pool)
                    .await?;
                jar
            };

            sqlx::query("UPDATE users SET last_ip = ?, last_ua = ?, last_seen_at = ? WHERE id = ?")
                .bind(&ip_str)
                .bind(user_agent)
                .bind(&now_str)
                .bind(&user.id)
                .execute(&state.pool)
                .await?;

            return Ok((user, updated_jar));
        }
    }

    // Rate-limit new guest creation per IP to prevent database flooding
    check_bucket_limit(
        &GUEST_LIMITS,
        format!("guest:{ip_str}"),
        GUEST_RATE_WINDOW,
        GUEST_RATE_MAX,
        "Too many new guest sessions from this IP; please wait a minute",
    )
    .await?;

    // Create a new guest user + session
    let user = create_guest_user(&state.pool, &ip_str, user_agent, &now_str).await?;
    let raw_token = generate_raw_token();
    create_session_row(
        &state.pool,
        &user.id,
        &raw_token,
        &ip_str,
        user_agent,
        now,
        state.config.session_ttl_days,
    )
    .await?;

    let updated_jar = jar.add(build_session_cookie(raw_token, &state.config));
    Ok((user, updated_jar))
}

pub async fn require_session_user(
    state: &AppState,
    jar: &CookieJar,
) -> Result<(SessionRow, UserRow), AppError> {
    let cookie = jar
        .get(SESSION_COOKIE_NAME)
        .ok_or_else(|| AppError::unauthorized("UNAUTHORIZED", "Authentication required"))?;
    let token_hash = hash_token(cookie.value());
    find_valid_session(&state.pool, &token_hash, Utc::now())
        .await?
        .ok_or_else(|| AppError::unauthorized("UNAUTHORIZED", "Invalid or expired session"))
}

pub async fn claim_account(
    state: &AppState,
    jar: CookieJar,
    client_ip: IpAddr,
    user_agent: Option<&str>,
    username: &str,
    password: Option<&str>,
) -> Result<(UserProfile, CookieJar), AppError> {
    let (session, user) = require_session_user(state, &jar).await?;
    if user.is_claimed != 0 {
        return Err(AppError::conflict(
            "ALREADY_CLAIMED",
            "Account is already claimed",
        ));
    }

    let trimmed = username.trim();
    validate_username(trimmed)?;

    let password_hash = match password {
        Some(pw) if !pw.is_empty() => {
            if pw.len() < 8 {
                return Err(AppError::bad_request(
                    "INVALID_PASSWORD",
                    "Password must be at least 8 characters",
                ));
            }
            if pw.len() > 128 {
                return Err(AppError::bad_request(
                    "INVALID_PASSWORD",
                    "Password must be at most 128 characters",
                ));
            }
            Some(hash_password(&state.hash_semaphore, pw.to_string()).await?)
        }
        _ => None,
    };

    let now = Utc::now();
    let now_str = now.to_rfc3339();
    let ip_str = client_ip.to_string();

    let update_res = sqlx::query(
        "UPDATE users SET username = ?, is_claimed = 1, password_hash = COALESCE(?, password_hash), last_ip = ?, last_ua = ?, last_seen_at = ? WHERE id = ?",
    )
    .bind(trimmed)
    .bind(&password_hash)
    .bind(&ip_str)
    .bind(user_agent)
    .bind(&now_str)
    .bind(&user.id)
    .execute(&state.pool)
    .await;

    if let Err(err) = update_res {
        if is_unique_violation(&err) {
            return Err(AppError::conflict(
                "USERNAME_TAKEN",
                "That username is already taken",
            ));
        }
        return Err(AppError::Database(err));
    }

    // Rotate session token on privilege change
    let new_raw = generate_raw_token();
    let new_hash = hash_token(&new_raw);
    let new_expires = (now + Duration::days(state.config.session_ttl_days)).to_rfc3339();
    sqlx::query(
        "UPDATE sessions SET token_hash = ?, rotated_at = ?, expires_at = ?, last_used_at = ? WHERE id = ?",
    )
    .bind(&new_hash)
    .bind(&now_str)
    .bind(&new_expires)
    .bind(&now_str)
    .bind(&session.id)
    .execute(&state.pool)
    .await?;

    let updated_user: UserRow = sqlx::query_as("SELECT * FROM users WHERE id = ?")
        .bind(&user.id)
        .fetch_one(&state.pool)
        .await?;

    let updated_jar = jar.add(build_session_cookie(new_raw, &state.config));
    Ok((UserProfile::from(updated_user), updated_jar))
}

pub async fn login_account(
    state: &AppState,
    jar: CookieJar,
    client_ip: IpAddr,
    user_agent: Option<&str>,
    username: &str,
    password: &str,
) -> Result<(UserProfile, CookieJar), AppError> {
    let trimmed = username.trim();
    if trimmed.is_empty() || password.is_empty() {
        return Err(AppError::bad_request(
            "INVALID_CREDENTIALS",
            "Username and password are required",
        ));
    }

    let ip_key = format!("ip:{client_ip}");
    let ip_user_key = format!("ipu:{client_ip}:{}", trimmed.to_ascii_lowercase());
    check_bucket_limit(
        &LOGIN_LIMITS,
        ip_key,
        LOGIN_RATE_WINDOW,
        LOGIN_RATE_MAX_IP,
        "Too many login attempts; please wait a minute",
    )
    .await?;
    check_bucket_limit(
        &LOGIN_LIMITS,
        ip_user_key,
        LOGIN_RATE_WINDOW,
        LOGIN_RATE_MAX_IP_USER,
        "Too many login attempts for this username; please wait a minute",
    )
    .await?;

    let user_opt: Option<UserRow> =
        sqlx::query_as("SELECT * FROM users WHERE username = ? COLLATE NOCASE")
            .bind(trimmed)
            .fetch_optional(&state.pool)
            .await?;

    // Always run Argon2 verification and return the same error to prevent username enumeration
    let Some(user) = user_opt else {
        let dummy = dummy_argon2_hash(state).await;
        if !dummy.is_empty() {
            let _ = verify_password(&state.hash_semaphore, password.to_string(), dummy).await;
        }
        return Err(AppError::unauthorized(
            "INVALID_CREDENTIALS",
            "Invalid username or password",
        ));
    };

    if user.is_claimed == 0 || user.password_hash.is_none() {
        let dummy = dummy_argon2_hash(state).await;
        if !dummy.is_empty() {
            let _ = verify_password(&state.hash_semaphore, password.to_string(), dummy).await;
        }
        return Err(AppError::unauthorized(
            "INVALID_CREDENTIALS",
            "Invalid username or password",
        ));
    }

    let stored_hash = user.password_hash.clone().unwrap();
    let valid = verify_password(&state.hash_semaphore, password.to_string(), stored_hash).await?;
    if !valid {
        return Err(AppError::unauthorized(
            "INVALID_CREDENTIALS",
            "Invalid username or password",
        ));
    }

    // Delete previous session if cookie was present
    if let Some(old_cookie) = jar.get(SESSION_COOKIE_NAME) {
        let old_hash = hash_token(old_cookie.value());
        sqlx::query("DELETE FROM sessions WHERE token_hash = ?")
            .bind(&old_hash)
            .execute(&state.pool)
            .await?;
    }

    let now = Utc::now();
    let now_str = now.to_rfc3339();
    let ip_str = client_ip.to_string();

    sqlx::query("UPDATE users SET last_ip = ?, last_ua = ?, last_seen_at = ? WHERE id = ?")
        .bind(&ip_str)
        .bind(user_agent)
        .bind(&now_str)
        .bind(&user.id)
        .execute(&state.pool)
        .await?;

    let raw_token = generate_raw_token();
    create_session_row(
        &state.pool,
        &user.id,
        &raw_token,
        &ip_str,
        user_agent,
        now,
        state.config.session_ttl_days,
    )
    .await?;

    let updated_jar = jar.add(build_session_cookie(raw_token, &state.config));
    Ok((UserProfile::from(user), updated_jar))
}

pub async fn logout_account(state: &AppState, jar: CookieJar) -> Result<CookieJar, AppError> {
    if let Some(cookie) = jar.get(SESSION_COOKIE_NAME) {
        let token_hash = hash_token(cookie.value());
        sqlx::query("DELETE FROM sessions WHERE token_hash = ?")
            .bind(&token_hash)
            .execute(&state.pool)
            .await?;
    }
    Ok(jar.add(build_clear_cookie(&state.config)))
}

async fn find_valid_session(
    pool: &SqlitePool,
    token_hash: &str,
    now: DateTime<Utc>,
) -> Result<Option<(SessionRow, UserRow)>, AppError> {
    let now_str = now.to_rfc3339();
    let session_opt: Option<SessionRow> = sqlx::query_as(
        "SELECT * FROM sessions
         WHERE token_hash = ?
            OR (prev_token_hash = ? AND prev_token_expires_at IS NOT NULL AND prev_token_expires_at > ?)",
    )
    .bind(token_hash)
    .bind(token_hash)
    .bind(&now_str)
    .fetch_optional(pool)
    .await?;

    let Some(session) = session_opt else {
        return Ok(None);
    };

    let is_expired = DateTime::parse_from_rfc3339(&session.expires_at)
        .map(|dt| dt.with_timezone(&Utc) <= now)
        .unwrap_or(true);

    if is_expired {
        sqlx::query("DELETE FROM sessions WHERE id = ?")
            .bind(&session.id)
            .execute(pool)
            .await?;
        return Ok(None);
    }

    let user_opt: Option<UserRow> = sqlx::query_as("SELECT * FROM users WHERE id = ?")
        .bind(&session.user_id)
        .fetch_optional(pool)
        .await?;

    Ok(user_opt.map(|u| (session, u)))
}

async fn create_guest_user(
    pool: &SqlitePool,
    ip_str: &str,
    user_agent: Option<&str>,
    now_str: &str,
) -> Result<UserRow, AppError> {
    for _ in 0..10 {
        let id = Uuid::new_v4().to_string();
        let username = generate_guest_username();
        let res = sqlx::query(
            "INSERT INTO users (id, username, is_claimed, created_ip, created_ua, last_ip, last_ua, created_at, last_seen_at) VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(&username)
        .bind(ip_str)
        .bind(user_agent)
        .bind(ip_str)
        .bind(user_agent)
        .bind(now_str)
        .bind(now_str)
        .execute(pool)
        .await;

        match res {
            Ok(_) => {
                let user: UserRow = sqlx::query_as("SELECT * FROM users WHERE id = ?")
                    .bind(&id)
                    .fetch_one(pool)
                    .await?;
                return Ok(user);
            }
            Err(err) if is_unique_violation(&err) => continue,
            Err(err) => return Err(AppError::Database(err)),
        }
    }
    Err(AppError::Internal(
        "failed to generate unique guest username".to_string(),
    ))
}

async fn create_session_row(
    pool: &SqlitePool,
    user_id: &str,
    raw_token: &str,
    ip_str: &str,
    user_agent: Option<&str>,
    now: DateTime<Utc>,
    ttl_days: i64,
) -> Result<(), AppError> {
    let session_id = Uuid::new_v4().to_string();
    let token_hash = hash_token(raw_token);
    let now_str = now.to_rfc3339();
    let expires_str = (now + Duration::days(ttl_days)).to_rfc3339();

    sqlx::query(
        "INSERT INTO sessions (id, user_id, token_hash, created_ip, created_ua, created_at, rotated_at, expires_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&session_id)
    .bind(user_id)
    .bind(&token_hash)
    .bind(ip_str)
    .bind(user_agent)
    .bind(&now_str)
    .bind(&now_str)
    .bind(&expires_str)
    .bind(&now_str)
    .execute(pool)
    .await?;

    Ok(())
}

fn is_unique_violation(err: &sqlx::Error) -> bool {
    match err {
        sqlx::Error::Database(db_err) => {
            db_err.code().as_deref() == Some("2067")
                || db_err.code().as_deref() == Some("1555")
                || db_err.message().contains("UNIQUE constraint failed")
        }
        _ => false,
    }
}

const HANDOFF_TTL_SECS: i64 = 300;
const HANDOFF_CODE_ALPHABET: &[u8] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedHandoff {
    pub token: String,
    pub code: String,
    pub redirect_path: String,
    pub expires_at: String,
    pub ttl_seconds: i64,
}

#[derive(Debug, FromRow)]
struct DeviceHandoffRow {
    id: String,
    user_id: String,
    redirect_path: String,
    expires_at: String,
    consumed_at: Option<String>,
}

fn sanitize_redirect_path(raw: Option<&str>) -> String {
    let trimmed = raw.unwrap_or("").trim();
    if trimmed.is_empty()
        || !trimmed.starts_with('/')
        || trimmed.starts_with("//")
        || trimmed.len() > 256
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    {
        return "/".to_string();
    }
    trimmed.to_string()
}

fn generate_handoff_code() -> String {
    let mut rng = OsRng;
    let mut raw = String::with_capacity(8);
    for _ in 0..8 {
        let idx = rng.gen_range(0..HANDOFF_CODE_ALPHABET.len());
        raw.push(HANDOFF_CODE_ALPHABET[idx] as char);
    }
    format!("{}-{}", &raw[..4], &raw[4..])
}

fn normalize_handoff_code(input: &str) -> Option<String> {
    let normalized: String = input
        .trim()
        .chars()
        .filter(|c| !matches!(c, '-' | ' ' | '\t' | '\n' | '\r'))
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if normalized.len() != 8
        || !normalized
            .bytes()
            .all(|b| HANDOFF_CODE_ALPHABET.contains(&b))
    {
        return None;
    }
    Some(normalized)
}

async fn check_handoff_rate_limit(
    state: &AppState,
    client_ip: IpAddr,
    is_redeem: bool,
    max_per_min: u32,
) -> Result<(), AppError> {
    let mut map = state.handoff_rate_limits.lock().await;
    let now = Instant::now();
    if map.len() > 4096 {
        map.retain(|_, (started, _)| now.duration_since(*started) < StdDuration::from_secs(120));
    }
    let entry = map.entry((client_ip, is_redeem)).or_insert((now, 0));
    if now.duration_since(entry.0) >= StdDuration::from_secs(60) {
        *entry = (now, 1);
        return Ok(());
    }
    if entry.1 >= max_per_min {
        return Err(AppError::too_many_requests(
            "RATE_LIMITED",
            "Too many device transfer attempts. Please wait a minute.",
        ));
    }
    entry.1 += 1;
    Ok(())
}

pub async fn create_device_handoff(
    state: &AppState,
    jar: &CookieJar,
    client_ip: IpAddr,
    redirect_path: Option<&str>,
) -> Result<CreatedHandoff, AppError> {
    check_handoff_rate_limit(state, client_ip, false, 20).await?;
    let (_session, user) = require_session_user(state, jar).await?;
    let clean_redirect = sanitize_redirect_path(redirect_path);

    let now = Utc::now();
    let now_str = now.to_rfc3339();
    let expires_str = (now + Duration::seconds(HANDOFF_TTL_SECS)).to_rfc3339();

    // Prune expired rows and cap unconsumed active codes per user
    sqlx::query("DELETE FROM device_handoffs WHERE expires_at <= ? OR consumed_at IS NOT NULL")
        .bind(&now_str)
        .execute(&state.pool)
        .await?;
    sqlx::query(
        "DELETE FROM device_handoffs
         WHERE id IN (
             SELECT id FROM device_handoffs
             WHERE user_id = ? AND consumed_at IS NULL
             ORDER BY created_at DESC LIMIT -1 OFFSET 4
         )",
    )
    .bind(&user.id)
    .execute(&state.pool)
    .await?;

    let mut raw_token = generate_raw_token();
    let mut formatted_code = generate_handoff_code();
    let mut created = false;
    for _ in 0..5 {
        let id = Uuid::new_v4().to_string();
        let token_hash = hash_token(&raw_token);
        let compact_code: String = formatted_code.chars().filter(|&c| c != '-').collect();
        let code_hash = hash_token(&format!("code:{compact_code}"));

        let res = sqlx::query(
            "INSERT INTO device_handoffs (id, user_id, token_hash, code_hash, redirect_path, created_at, expires_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(&user.id)
        .bind(&token_hash)
        .bind(&code_hash)
        .bind(&clean_redirect)
        .bind(&now_str)
        .bind(&expires_str)
        .execute(&state.pool)
        .await;

        match res {
            Ok(_) => {
                created = true;
                break;
            }
            Err(err) if is_unique_violation(&err) => {
                raw_token = generate_raw_token();
                formatted_code = generate_handoff_code();
                continue;
            }
            Err(err) => return Err(AppError::Database(err)),
        }
    }

    if !created {
        return Err(AppError::Internal(
            "failed to create unique device transfer code".to_string(),
        ));
    }

    Ok(CreatedHandoff {
        token: raw_token,
        code: formatted_code,
        redirect_path: clean_redirect,
        expires_at: expires_str,
        ttl_seconds: HANDOFF_TTL_SECS,
    })
}

pub async fn redeem_device_handoff(
    state: &AppState,
    jar: CookieJar,
    client_ip: IpAddr,
    user_agent: Option<&str>,
    token: Option<&str>,
    code: Option<&str>,
) -> Result<(UserProfile, String, CookieJar), AppError> {
    check_handoff_rate_limit(state, client_ip, true, 10).await?;

    let token_clean = token.map(str::trim).filter(|s| !s.is_empty());
    let code_clean = code.map(str::trim).filter(|s| !s.is_empty());

    let row_opt: Option<DeviceHandoffRow> = if let Some(tok) = token_clean {
        if tok.len() > 128 {
            return Err(AppError::bad_request(
                "INVALID_HANDOFF",
                "Invalid transfer link",
            ));
        }
        let th = hash_token(tok);
        sqlx::query_as("SELECT id, user_id, redirect_path, expires_at, consumed_at FROM device_handoffs WHERE token_hash = ?")
            .bind(&th)
            .fetch_optional(&state.pool)
            .await?
    } else if let Some(raw_code) = code_clean {
        let Some(norm) = normalize_handoff_code(raw_code) else {
            return Err(AppError::bad_request(
                "INVALID_HANDOFF_CODE",
                "Enter the 8-character transfer code (e.g. ABCD-EFGH)",
            ));
        };
        let ch = hash_token(&format!("code:{norm}"));
        sqlx::query_as("SELECT id, user_id, redirect_path, expires_at, consumed_at FROM device_handoffs WHERE code_hash = ?")
            .bind(&ch)
            .fetch_optional(&state.pool)
            .await?
    } else {
        return Err(AppError::bad_request(
            "MISSING_HANDOFF",
            "Transfer token or code is required",
        ));
    };

    let Some(row) = row_opt else {
        return Err(AppError::unauthorized(
            "INVALID_HANDOFF",
            "Transfer code is invalid, expired, or already used",
        ));
    };

    let now = Utc::now();
    let now_str = now.to_rfc3339();
    let is_expired = DateTime::parse_from_rfc3339(&row.expires_at)
        .map(|dt| dt.with_timezone(&Utc) <= now)
        .unwrap_or(true);
    if row.consumed_at.is_some() || is_expired {
        return Err(AppError::unauthorized(
            "HANDOFF_EXPIRED",
            "Transfer code is expired or has already been used",
        ));
    }

    // Consume atomically so concurrent redeems cannot both succeed
    let consumed = sqlx::query(
        "UPDATE device_handoffs
         SET consumed_at = ?
         WHERE id = ? AND consumed_at IS NULL AND expires_at > ?",
    )
    .bind(&now_str)
    .bind(&row.id)
    .bind(&now_str)
    .execute(&state.pool)
    .await?;

    if consumed.rows_affected() != 1 {
        return Err(AppError::unauthorized(
            "HANDOFF_EXPIRED",
            "Transfer code has already been used or expired",
        ));
    }

    let user: UserRow = sqlx::query_as("SELECT * FROM users WHERE id = ?")
        .bind(&row.user_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::not_found("USER_NOT_FOUND", "Account no longer exists"))?;

    // Only delete this receiving device's old cookie session, keeping the source device connected
    if let Some(old_cookie) = jar.get(SESSION_COOKIE_NAME) {
        let old_hash = hash_token(old_cookie.value());
        sqlx::query("DELETE FROM sessions WHERE token_hash = ?")
            .bind(&old_hash)
            .execute(&state.pool)
            .await?;
    }

    let ip_str = client_ip.to_string();
    sqlx::query("UPDATE users SET last_ip = ?, last_ua = ?, last_seen_at = ? WHERE id = ?")
        .bind(&ip_str)
        .bind(user_agent)
        .bind(&now_str)
        .bind(&user.id)
        .execute(&state.pool)
        .await?;

    let raw_session_token = generate_raw_token();
    create_session_row(
        &state.pool,
        &user.id,
        &raw_session_token,
        &ip_str,
        user_agent,
        now,
        state.config.session_ttl_days,
    )
    .await?;

    let updated_jar = jar.add(build_session_cookie(raw_session_token, &state.config));
    Ok((UserProfile::from(user), row.redirect_path, updated_jar))
}
