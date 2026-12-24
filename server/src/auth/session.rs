use crate::{
    auth::password::{hash_password, verify_password},
    config::Config,
    models::{AppError, SessionRow, UserProfile, UserRow},
    AppState,
};
use axum_extra::extract::cookie::{Cookie, CookieJar, SameSite};
use chrono::{DateTime, Duration, Utc};
use rand::{rngs::OsRng, Rng, RngCore};
use sha2::{Digest, Sha256};
use sqlx::SqlitePool;
use std::net::IpAddr;
use uuid::Uuid;

pub const SESSION_COOKIE_NAME: &str = "cp_session";
const TOKEN_ROTATION_HOURS: i64 = 24;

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
                jar.add(build_session_cookie(new_raw, &state.config))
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

    let user_opt: Option<UserRow> =
        sqlx::query_as("SELECT * FROM users WHERE username = ? COLLATE NOCASE")
            .bind(trimmed)
            .fetch_optional(&state.pool)
            .await?;

    let user = user_opt.ok_or_else(|| {
        AppError::unauthorized("INVALID_CREDENTIALS", "Invalid username or password")
    })?;

    if user.is_claimed == 0 {
        return Err(AppError::unauthorized(
            "INVALID_CREDENTIALS",
            "Invalid username or password",
        ));
    }

    let stored_hash = user.password_hash.clone().ok_or_else(|| {
        AppError::unauthorized(
            "NO_PASSWORD_SET",
            "This claimed account does not have a password configured",
        )
    })?;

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
    let session_opt: Option<SessionRow> =
        sqlx::query_as("SELECT * FROM sessions WHERE token_hash = ?")
            .bind(token_hash)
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
