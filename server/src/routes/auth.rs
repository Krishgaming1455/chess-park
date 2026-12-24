use crate::{
    auth::session::{claim_account, get_or_create_guest, login_account, logout_account},
    middleware::client_ip::ClientIp,
    models::{AppError, UserProfile},
    AppState,
};
use axum::{
    extract::State,
    http::{header, HeaderMap, StatusCode},
    Json,
};
use axum_extra::extract::cookie::CookieJar;
use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub struct ClaimRequest {
    pub username: String,
    pub password: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct LoginRequest {
    pub username: String,
    pub password: String,
}

pub async fn me(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    jar: CookieJar,
) -> Result<(CookieJar, Json<UserProfile>), AppError> {
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok());
    let (user, updated_jar) = get_or_create_guest(&state, jar, ip, ua).await?;
    Ok((updated_jar, Json(UserProfile::from(user))))
}

pub async fn claim(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    jar: CookieJar,
    Json(body): Json<ClaimRequest>,
) -> Result<(CookieJar, Json<UserProfile>), AppError> {
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok());
    let (profile, updated_jar) = claim_account(
        &state,
        jar,
        ip,
        ua,
        &body.username,
        body.password.as_deref(),
    )
    .await?;
    Ok((updated_jar, Json(profile)))
}

pub async fn login(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    jar: CookieJar,
    Json(body): Json<LoginRequest>,
) -> Result<(CookieJar, Json<UserProfile>), AppError> {
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok());
    let (profile, updated_jar) =
        login_account(&state, jar, ip, ua, &body.username, &body.password).await?;
    Ok((updated_jar, Json(profile)))
}

pub async fn logout(
    State(state): State<AppState>,
    jar: CookieJar,
) -> Result<(CookieJar, StatusCode), AppError> {
    let updated_jar = logout_account(&state, jar).await?;
    Ok((updated_jar, StatusCode::NO_CONTENT))
}
