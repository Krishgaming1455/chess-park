use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;

#[derive(Debug, Clone, FromRow)]
pub struct UserRow {
    pub id: String,
    pub username: String,
    pub is_claimed: i64,
    pub password_hash: Option<String>,
    pub rating_bullet: i64,
    pub rating_blitz: i64,
    pub rating_rapid: i64,
    pub peak_bullet: i64,
    pub peak_blitz: i64,
    pub peak_rapid: i64,
    pub games_played: i64,
    pub wins: i64,
    pub losses: i64,
    pub draws: i64,
    pub created_ip: Option<String>,
    pub created_ua: Option<String>,
    pub last_ip: Option<String>,
    pub last_ua: Option<String>,
    pub created_at: String,
    pub last_seen_at: String,
    pub chesscom_username: Option<String>,
    pub lichess_username: Option<String>,
}

#[derive(Debug, Clone, FromRow)]
pub struct SessionRow {
    pub id: String,
    pub user_id: String,
    pub token_hash: String,
    pub created_ip: Option<String>,
    pub created_ua: Option<String>,
    pub created_at: String,
    pub rotated_at: String,
    pub expires_at: String,
    pub last_used_at: String,
    pub prev_token_hash: Option<String>,
    pub prev_token_expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RatingsSummary {
    pub bullet: i64,
    pub blitz: i64,
    pub rapid: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserStats {
    pub games_played: i64,
    pub wins: i64,
    pub losses: i64,
    pub draws: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserProfile {
    pub id: String,
    pub username: String,
    pub is_claimed: bool,
    pub ratings: RatingsSummary,
    pub peaks: RatingsSummary,
    pub stats: UserStats,
    pub created_at: String,
    pub chesscom_username: Option<String>,
    pub lichess_username: Option<String>,
}

impl From<UserRow> for UserProfile {
    fn from(row: UserRow) -> Self {
        Self {
            id: row.id,
            username: row.username,
            is_claimed: row.is_claimed != 0,
            ratings: RatingsSummary {
                bullet: row.rating_bullet,
                blitz: row.rating_blitz,
                rapid: row.rating_rapid,
            },
            peaks: RatingsSummary {
                bullet: row.peak_bullet,
                blitz: row.peak_blitz,
                rapid: row.peak_rapid,
            },
            stats: UserStats {
                games_played: row.games_played,
                wins: row.wins,
                losses: row.losses,
                draws: row.draws,
            },
            created_at: row.created_at,
            chesscom_username: row.chesscom_username,
            lichess_username: row.lichess_username,
        }
    }
}

#[derive(Debug, Serialize)]
struct ErrorEnvelope {
    error: ErrorBody,
}

#[derive(Debug, Serialize)]
struct ErrorBody {
    code: &'static str,
    message: String,
}

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("Bad request: {0}")]
    BadRequest(&'static str, String),

    #[error("Unauthorized: {0}")]
    Unauthorized(&'static str, String),

    #[error("Forbidden: {0}")]
    Forbidden(&'static str, String),

    #[error("Conflict: {0}")]
    Conflict(&'static str, String),

    #[error("Not found: {0}")]
    NotFound(&'static str, String),

    #[error("Too many requests: {0}")]
    TooManyRequests(&'static str, String),

    #[error("Service unavailable: {0}")]
    ServiceUnavailable(&'static str, String),

    #[error("Database error: {0}")]
    Database(#[from] sqlx::Error),

    #[error("Internal error: {0}")]
    Internal(String),
}

impl AppError {
    pub fn bad_request(code: &'static str, msg: impl Into<String>) -> Self {
        Self::BadRequest(code, msg.into())
    }

    pub fn unauthorized(code: &'static str, msg: impl Into<String>) -> Self {
        Self::Unauthorized(code, msg.into())
    }

    pub fn forbidden(code: &'static str, msg: impl Into<String>) -> Self {
        Self::Forbidden(code, msg.into())
    }

    pub fn conflict(code: &'static str, msg: impl Into<String>) -> Self {
        Self::Conflict(code, msg.into())
    }

    pub fn not_found(code: &'static str, msg: impl Into<String>) -> Self {
        Self::NotFound(code, msg.into())
    }

    pub fn too_many_requests(code: &'static str, msg: impl Into<String>) -> Self {
        Self::TooManyRequests(code, msg.into())
    }

    pub fn service_unavailable(code: &'static str, msg: impl Into<String>) -> Self {
        Self::ServiceUnavailable(code, msg.into())
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, code, message) = match self {
            AppError::BadRequest(code, msg) => (StatusCode::BAD_REQUEST, code, msg),
            AppError::Unauthorized(code, msg) => (StatusCode::UNAUTHORIZED, code, msg),
            AppError::Forbidden(code, msg) => (StatusCode::FORBIDDEN, code, msg),
            AppError::Conflict(code, msg) => (StatusCode::CONFLICT, code, msg),
            AppError::NotFound(code, msg) => (StatusCode::NOT_FOUND, code, msg),
            AppError::TooManyRequests(code, msg) => (StatusCode::TOO_MANY_REQUESTS, code, msg),
            AppError::ServiceUnavailable(code, msg) => (StatusCode::SERVICE_UNAVAILABLE, code, msg),
            AppError::Database(err) => {
                tracing::error!(error = %err, "database error");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "INTERNAL_ERROR",
                    "Internal database error".to_string(),
                )
            }
            AppError::Internal(msg) => {
                tracing::error!(error = %msg, "internal error");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "INTERNAL_ERROR",
                    "Internal server error".to_string(),
                )
            }
        };

        let body = Json(ErrorEnvelope {
            error: ErrorBody { code, message },
        });
        (status, body).into_response()
    }
}
