use crate::{
    auth::session::{
        claim_account, create_device_handoff, get_or_create_guest, login_account, logout_account,
        redeem_device_handoff, CreatedHandoff,
    },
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
use serde::{Deserialize, Serialize};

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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateHandoffRequest {
    pub redirect_path: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeemHandoffRequest {
    pub token: Option<String>,
    pub code: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeemHandoffResponse {
    pub user: UserProfile,
    pub redirect_path: String,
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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkedProfilesRequest {
    pub chesscom_username: Option<String>,
    pub lichess_username: Option<String>,
}

fn sanitize_external_username(raw: Option<&str>) -> Result<Option<String>, AppError> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if s.len() > 32
        || !s
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(AppError::bad_request(
            "INVALID_USERNAME",
            "Linked usernames must be 1-32 characters (letters, numbers, _ or -)",
        ));
    }
    Ok(Some(s.to_string()))
}

pub async fn update_linked_profiles(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    jar: CookieJar,
    Json(body): Json<LinkedProfilesRequest>,
) -> Result<(CookieJar, Json<UserProfile>), AppError> {
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok());
    let (user, updated_jar) = get_or_create_guest(&state, jar, ip, ua).await?;
    let chesscom = sanitize_external_username(body.chesscom_username.as_deref())?;
    let lichess = sanitize_external_username(body.lichess_username.as_deref())?;

    sqlx::query("UPDATE users SET chesscom_username = ?, lichess_username = ? WHERE id = ?")
        .bind(&chesscom)
        .bind(&lichess)
        .bind(&user.id)
        .execute(&state.pool)
        .await?;

    let mut updated = user;
    updated.chesscom_username = chesscom;
    updated.lichess_username = lichess;
    Ok((updated_jar, Json(UserProfile::from(updated))))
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

pub async fn create_handoff(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    jar: CookieJar,
    body: Option<Json<CreateHandoffRequest>>,
) -> Result<Json<CreatedHandoff>, AppError> {
    let redirect = body.and_then(|b| b.0.redirect_path);
    let created = create_device_handoff(&state, &jar, ip, redirect.as_deref()).await?;
    Ok(Json(created))
}

pub async fn redeem_handoff(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    jar: CookieJar,
    Json(body): Json<RedeemHandoffRequest>,
) -> Result<(CookieJar, Json<RedeemHandoffResponse>), AppError> {
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok());
    let (user, redirect_path, updated_jar) = redeem_device_handoff(
        &state,
        jar,
        ip,
        ua,
        body.token.as_deref(),
        body.code.as_deref(),
    )
    .await?;
    Ok((updated_jar, Json(RedeemHandoffResponse { user, redirect_path })))
}
