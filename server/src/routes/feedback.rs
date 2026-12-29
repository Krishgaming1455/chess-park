use crate::{auth::session::require_session_user, models::AppError, AppState};
use axum::{
    body::Body,
    extract::{Multipart, Path, Query, State},
    http::{header, HeaderValue, StatusCode},
    response::Response,
    Json,
};
use axum_extra::extract::cookie::CookieJar;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use std::path::PathBuf;
use uuid::Uuid;

const MAX_IMAGE_BYTES: usize = 2 * 1024 * 1024;
const MAX_MESSAGE_LEN: usize = 2000;
const MAX_OPEN_PER_USER: i64 = 10;

#[derive(Debug, Clone, FromRow)]
struct FeedbackRow {
    id: String,
    user_id: String,
    username: String,
    category: String,
    message: String,
    page_url: Option<String>,
    image_path: Option<String>,
    status: String,
    resolution_note: Option<String>,
    created_at: String,
    resolved_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackItem {
    pub id: String,
    pub user_id: String,
    pub username: String,
    pub category: String,
    pub message: String,
    pub page_url: Option<String>,
    pub has_image: bool,
    pub image_url: Option<String>,
    pub status: String,
    pub resolution_note: Option<String>,
    pub created_at: String,
    pub resolved_at: Option<String>,
}

impl From<FeedbackRow> for FeedbackItem {
    fn from(r: FeedbackRow) -> Self {
        let has_image = r.image_path.is_some();
        let image_url = if has_image {
            Some(format!("/api/v1/feedback/{}/image", r.id))
        } else {
            None
        };
        Self {
            id: r.id,
            user_id: r.user_id,
            username: r.username,
            category: r.category,
            message: r.message,
            page_url: r.page_url,
            has_image,
            image_url,
            status: r.status,
            resolution_note: r.resolution_note,
            created_at: r.created_at,
            resolved_at: r.resolved_at,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct ListFeedbackQuery {
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ResolveRequest {
    pub note: Option<String>,
}

fn upload_dir_from_db_url(db_url: &str) -> PathBuf {
    let stripped = db_url
        .strip_prefix("sqlite://")
        .or_else(|| db_url.strip_prefix("sqlite:"))
        .unwrap_or(db_url);
    let path_part = stripped.split('?').next().unwrap_or(stripped);
    if path_part.is_empty() || path_part == ":memory:" {
        return std::env::temp_dir().join("chess_park_feedback_uploads");
    }
    let db_path = PathBuf::from(path_part);
    db_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| p.join("feedback_uploads"))
        .unwrap_or_else(|| PathBuf::from("./data/feedback_uploads"))
}

fn detect_image_ext(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.len() >= 8 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some(("png", "image/png"));
    }
    if bytes.len() >= 3 && bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return Some(("jpg", "image/jpeg"));
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some(("webp", "image/webp"));
    }
    None
}

pub async fn list_feedback(
    State(state): State<AppState>,
    jar: CookieJar,
    Query(query): Query<ListFeedbackQuery>,
) -> Result<Json<Vec<FeedbackItem>>, AppError> {
    let (_session, user) = require_session_user(&state, &jar).await?;
    let is_admin = state.config.is_admin_username(&user.username);
    let rows: Vec<FeedbackRow> = match (is_admin, query.status.as_deref()) {
        (true, Some("open")) | (true, Some("resolved")) => {
            sqlx::query_as::<_, FeedbackRow>(
                "SELECT * FROM feedback_items WHERE status = ? ORDER BY created_at DESC LIMIT 100",
            )
            .bind(query.status.as_deref().unwrap())
            .fetch_all(&state.pool)
            .await?
        }
        (true, _) => {
            sqlx::query_as::<_, FeedbackRow>(
                "SELECT * FROM feedback_items ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, created_at DESC LIMIT 100",
            )
            .fetch_all(&state.pool)
            .await?
        }
        (false, Some("open")) | (false, Some("resolved")) => {
            sqlx::query_as::<_, FeedbackRow>(
                "SELECT * FROM feedback_items WHERE user_id = ? AND status = ? ORDER BY created_at DESC LIMIT 100",
            )
            .bind(&user.id)
            .bind(query.status.as_deref().unwrap())
            .fetch_all(&state.pool)
            .await?
        }
        (false, _) => {
            sqlx::query_as::<_, FeedbackRow>(
                "SELECT * FROM feedback_items WHERE user_id = ? ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, created_at DESC LIMIT 100",
            )
            .bind(&user.id)
            .fetch_all(&state.pool)
            .await?
        }
    };

    Ok(Json(rows.into_iter().map(FeedbackItem::from).collect()))
}

pub async fn create_feedback(
    State(state): State<AppState>,
    jar: CookieJar,
    mut multipart: Multipart,
) -> Result<(StatusCode, Json<FeedbackItem>), AppError> {
    let (_session, user) = require_session_user(&state, &jar).await?;

    let open_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM feedback_items WHERE user_id = ? AND status = 'open'",
    )
    .bind(&user.id)
    .fetch_one(&state.pool)
    .await?;
    if open_count >= MAX_OPEN_PER_USER {
        return Err(AppError::bad_request(
            "FEEDBACK_LIMIT",
            "Too many open feedback items; please wait for existing items to be resolved.",
        ));
    }

    let mut category = "bug".to_string();
    let mut message = String::new();
    let mut page_url: Option<String> = None;
    let mut image_bytes: Option<Vec<u8>> = None;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|e| AppError::bad_request("INVALID_MULTIPART", format!("Invalid upload: {e}")))?
    {
        let name = field.name().unwrap_or_default().to_string();
        match name.as_str() {
            "category" => {
                let val = field.text().await.map_err(|_| {
                    AppError::bad_request("INVALID_MULTIPART", "Invalid category field")
                })?;
                let lower = val.trim().to_ascii_lowercase();
                if matches!(lower.as_str(), "bug" | "feature" | "analysis" | "other") {
                    category = lower;
                }
            }
            "message" => {
                message = field
                    .text()
                    .await
                    .map_err(|_| {
                        AppError::bad_request("INVALID_MULTIPART", "Invalid message field")
                    })?
                    .trim()
                    .to_string();
            }
            "pageUrl" => {
                let val = field.text().await.unwrap_or_default();
                let trimmed = val.trim();
                if !trimmed.is_empty() {
                    page_url = Some(trimmed.chars().take(200).collect());
                }
            }
            "image" => {
                let data = field.bytes().await.map_err(|_| {
                    AppError::bad_request("IMAGE_TOO_LARGE", "Could not read image upload")
                })?;
                if !data.is_empty() {
                    if data.len() > MAX_IMAGE_BYTES {
                        return Err(AppError::bad_request(
                            "IMAGE_TOO_LARGE",
                            "Attached image exceeds 2 MB limit",
                        ));
                    }
                    image_bytes = Some(data.to_vec());
                }
            }
            _ => {}
        }
    }

    if message.is_empty() || message.chars().count() > MAX_MESSAGE_LEN {
        return Err(AppError::bad_request(
            "INVALID_MESSAGE",
            "Feedback message must be 1 to 2000 characters",
        ));
    }

    let id = Uuid::new_v4().to_string();
    let now = Utc::now().to_rfc3339();
    let mut stored_filename: Option<String> = None;

    if let Some(bytes) = image_bytes {
        let (ext, _mime) = detect_image_ext(&bytes).ok_or_else(|| {
            AppError::bad_request(
                "UNSUPPORTED_IMAGE",
                "Only PNG, JPEG, or WebP screenshots are supported",
            )
        })?;
        let dir = upload_dir_from_db_url(&state.config.database_url);
        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(|e| AppError::Internal(format!("Failed to create upload dir: {e}")))?;
        let fname = format!("{id}.{ext}");
        let dest = dir.join(&fname);
        tokio::fs::write(&dest, &bytes)
            .await
            .map_err(|e| AppError::Internal(format!("Failed to write upload: {e}")))?;
        stored_filename = Some(fname);
    }

    sqlx::query(
        "INSERT INTO feedback_items (id, user_id, username, category, message, page_url, image_path, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)",
    )
    .bind(&id)
    .bind(&user.id)
    .bind(&user.username)
    .bind(&category)
    .bind(&message)
    .bind(&page_url)
    .bind(&stored_filename)
    .bind(&now)
    .execute(&state.pool)
    .await?;

    let row = sqlx::query_as::<_, FeedbackRow>("SELECT * FROM feedback_items WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;

    Ok((StatusCode::CREATED, Json(FeedbackItem::from(row))))
}

pub async fn get_feedback_image(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let (_session, user) = require_session_user(&state, &jar).await?;
    let is_admin = state.config.is_admin_username(&user.username);
    let row: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT user_id, image_path FROM feedback_items WHERE id = ?")
            .bind(&id)
            .fetch_optional(&state.pool)
            .await?;

    let (owner_id, image_path) =
        row.ok_or_else(|| AppError::not_found("NOT_FOUND", "Feedback image not found"))?;
    if !is_admin && owner_id != user.id {
        return Err(AppError::forbidden(
            "FORBIDDEN",
            "You can only view screenshots on your own feedback items",
        ));
    }

    let fname = image_path
        .ok_or_else(|| AppError::not_found("NOT_FOUND", "Feedback image not found"))?;
    let safe_name = PathBuf::from(&fname)
        .file_name()
        .map(|s| s.to_os_string())
        .ok_or_else(|| AppError::not_found("NOT_FOUND", "Invalid image path"))?;

    let full_path = upload_dir_from_db_url(&state.config.database_url).join(safe_name);
    let bytes = tokio::fs::read(&full_path)
        .await
        .map_err(|_| AppError::not_found("NOT_FOUND", "Image file not found on disk"))?;

    let (_, mime) = detect_image_ext(&bytes).unwrap_or(("bin", "application/octet-stream"));
    let mut resp = Response::new(Body::from(bytes));
    resp.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    resp.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    Ok(resp)
}

pub async fn resolve_feedback(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
    body: Option<Json<ResolveRequest>>,
) -> Result<Json<FeedbackItem>, AppError> {
    let (_session, user) = require_session_user(&state, &jar).await?;
    if !state.config.is_admin_username(&user.username) {
        return Err(AppError::forbidden(
            "FORBIDDEN",
            "Only admins can resolve feedback items",
        ));
    }
    let now = Utc::now().to_rfc3339();
    let note = body
        .and_then(|b| b.0.note)
        .map(|s| s.trim().chars().take(500).collect::<String>())
        .filter(|s| !s.is_empty());

    let res = sqlx::query(
        "UPDATE feedback_items SET status = 'resolved', resolution_note = ?, resolved_at = ? WHERE id = ?",
    )
    .bind(&note)
    .bind(&now)
    .bind(&id)
    .execute(&state.pool)
    .await?;

    if res.rows_affected() == 0 {
        return Err(AppError::not_found("NOT_FOUND", "Feedback item not found"));
    }

    let row = sqlx::query_as::<_, FeedbackRow>("SELECT * FROM feedback_items WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;

    Ok(Json(FeedbackItem::from(row)))
}

pub async fn reopen_feedback(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Json<FeedbackItem>, AppError> {
    let (_session, user) = require_session_user(&state, &jar).await?;
    if !state.config.is_admin_username(&user.username) {
        return Err(AppError::forbidden(
            "FORBIDDEN",
            "Only admins can reopen feedback items",
        ));
    }
    let res = sqlx::query(
        "UPDATE feedback_items SET status = 'open', resolved_at = NULL WHERE id = ?",
    )
    .bind(&id)
    .execute(&state.pool)
    .await?;

    if res.rows_affected() == 0 {
        return Err(AppError::not_found("NOT_FOUND", "Feedback item not found"));
    }

    let row = sqlx::query_as::<_, FeedbackRow>("SELECT * FROM feedback_items WHERE id = ?")
        .bind(&id)
        .fetch_one(&state.pool)
        .await?;

    Ok(Json(FeedbackItem::from(row)))
}
