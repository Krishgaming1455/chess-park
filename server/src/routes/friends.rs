use crate::{
    auth::session::require_session_user,
    models::{AppError, RatingsSummary, UserRow},
    AppState,
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use axum_extra::extract::cookie::CookieJar;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use uuid::Uuid;

#[derive(Debug, Clone, FromRow)]
struct FriendshipRow {
    pub id: String,
    pub requester_id: String,
    pub addressee_id: String,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FriendSummary {
    pub id: String,
    pub user_id: String,
    pub username: String,
    pub is_claimed: bool,
    pub ratings: RatingsSummary,
    pub last_seen_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FriendRequestSummary {
    pub id: String,
    pub user_id: String,
    pub username: String,
    pub status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FriendsListResponse {
    pub friends: Vec<FriendSummary>,
    pub incoming: Vec<FriendRequestSummary>,
    pub outgoing: Vec<FriendRequestSummary>,
}

#[derive(Debug, Deserialize)]
pub struct SendFriendRequestBody {
    pub username: String,
}

pub async fn list_friends(
    State(state): State<AppState>,
    jar: CookieJar,
) -> Result<Json<FriendsListResponse>, AppError> {
    let (_session, me) = require_session_user(&state, &jar).await?;

    let rows: Vec<FriendshipRow> = sqlx::query_as(
        "SELECT * FROM friendships WHERE (requester_id = ? OR addressee_id = ?) AND status IN ('accepted', 'pending') ORDER BY updated_at DESC",
    )
    .bind(&me.id)
    .bind(&me.id)
    .fetch_all(&state.pool)
    .await?;

    let mut friends = Vec::new();
    let mut incoming = Vec::new();
    let mut outgoing = Vec::new();

    for row in rows {
        let other_id = if row.requester_id == me.id {
            &row.addressee_id
        } else {
            &row.requester_id
        };

        let Some(other): Option<UserRow> = sqlx::query_as("SELECT * FROM users WHERE id = ?")
            .bind(other_id)
            .fetch_optional(&state.pool)
            .await?
        else {
            continue;
        };

        if row.status == "accepted" {
            friends.push(FriendSummary {
                id: row.id,
                user_id: other.id,
                username: other.username,
                is_claimed: other.is_claimed != 0,
                ratings: RatingsSummary {
                    bullet: other.rating_bullet,
                    blitz: other.rating_blitz,
                    rapid: other.rating_rapid,
                },
                last_seen_at: other.last_seen_at,
            });
        } else if row.status == "pending" {
            let summary = FriendRequestSummary {
                id: row.id,
                user_id: other.id,
                username: other.username,
                status: row.status,
                created_at: row.created_at,
                updated_at: row.updated_at,
            };
            if row.addressee_id == me.id {
                incoming.push(summary);
            } else {
                outgoing.push(summary);
            }
        }
    }

    Ok(Json(FriendsListResponse {
        friends,
        incoming,
        outgoing,
    }))
}

pub async fn send_friend_request(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(body): Json<SendFriendRequestBody>,
) -> Result<(StatusCode, Json<FriendRequestSummary>), AppError> {
    let (_session, me) = require_session_user(&state, &jar).await?;
    let target_username = body.username.trim();
    if target_username.is_empty() {
        return Err(AppError::bad_request(
            "INVALID_USERNAME",
            "Username is required",
        ));
    }

    let target: UserRow =
        sqlx::query_as("SELECT * FROM users WHERE username = ? COLLATE NOCASE")
            .bind(target_username)
            .fetch_optional(&state.pool)
            .await?
            .ok_or_else(|| AppError::not_found("NOT_FOUND", "User not found"))?;

    if target.id == me.id {
        return Err(AppError::bad_request(
            "SELF_REQUEST",
            "Cannot send a friend request to yourself",
        ));
    }

    let existing: Option<FriendshipRow> = sqlx::query_as(
        "SELECT * FROM friendships WHERE (requester_id = ? AND addressee_id = ?) OR (requester_id = ? AND addressee_id = ?)",
    )
    .bind(&me.id)
    .bind(&target.id)
    .bind(&target.id)
    .bind(&me.id)
    .fetch_optional(&state.pool)
    .await?;

    if let Some(row) = existing {
        match row.status.as_str() {
            "accepted" => {
                return Err(AppError::conflict(
                    "ALREADY_FRIENDS",
                    "You are already friends with this user",
                ));
            }
            "pending" => {
                return Err(AppError::conflict(
                    "REQUEST_EXISTS",
                    "A pending friend request already exists between you and this user",
                ));
            }
            _ => {
                // Enforce a 24-hour cooldown when re-requesting someone who declined you
                if row.status == "declined" && row.requester_id == me.id {
                    if let Ok(declined_at) = chrono::DateTime::parse_from_rfc3339(&row.updated_at) {
                        let age = Utc::now().signed_duration_since(declined_at.with_timezone(&Utc));
                        if age < chrono::Duration::hours(24) {
                            return Err(AppError::too_many_requests(
                                "REQUEST_COOLDOWN",
                                "This user recently declined your request; please wait 24 hours before trying again",
                            ));
                        }
                    }
                }
                sqlx::query("DELETE FROM friendships WHERE id = ?")
                    .bind(&row.id)
                    .execute(&state.pool)
                    .await?;
            }
        }
    }

    let id = Uuid::new_v4().to_string();
    let now_str = Utc::now().to_rfc3339();

    sqlx::query(
        "INSERT INTO friendships (id, requester_id, addressee_id, status, created_at, updated_at) VALUES (?, ?, ?, 'pending', ?, ?)",
    )
    .bind(&id)
    .bind(&me.id)
    .bind(&target.id)
    .bind(&now_str)
    .bind(&now_str)
    .execute(&state.pool)
    .await?;

    Ok((
        StatusCode::CREATED,
        Json(FriendRequestSummary {
            id,
            user_id: target.id,
            username: target.username,
            status: "pending".to_string(),
            created_at: now_str.clone(),
            updated_at: now_str,
        }),
    ))
}

pub async fn accept_friend_request(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Json<FriendRequestSummary>, AppError> {
    respond_to_request(&state, &jar, &id, "accepted").await
}

pub async fn decline_friend_request(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<Json<FriendRequestSummary>, AppError> {
    respond_to_request(&state, &jar, &id, "declined").await
}

async fn respond_to_request(
    state: &AppState,
    jar: &CookieJar,
    id: &str,
    new_status: &str,
) -> Result<Json<FriendRequestSummary>, AppError> {
    let (_session, me) = require_session_user(state, jar).await?;

    let row: FriendshipRow = sqlx::query_as("SELECT * FROM friendships WHERE id = ?")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::not_found("NOT_FOUND", "Friend request not found"))?;

    if row.addressee_id != me.id {
        return Err(AppError::forbidden(
            "FORBIDDEN",
            "Only the addressee can respond to this friend request",
        ));
    }

    if row.status != "pending" {
        return Err(AppError::conflict(
            "INVALID_STATE",
            "Friend request is no longer pending",
        ));
    }

    let now_str = Utc::now().to_rfc3339();
    sqlx::query("UPDATE friendships SET status = ?, updated_at = ? WHERE id = ?")
        .bind(new_status)
        .bind(&now_str)
        .bind(&row.id)
        .execute(&state.pool)
        .await?;

    let requester: UserRow = sqlx::query_as("SELECT * FROM users WHERE id = ?")
        .bind(&row.requester_id)
        .fetch_one(&state.pool)
        .await?;

    Ok(Json(FriendRequestSummary {
        id: row.id,
        user_id: requester.id,
        username: requester.username,
        status: new_status.to_string(),
        created_at: row.created_at,
        updated_at: now_str,
    }))
}

pub async fn delete_friendship(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<StatusCode, AppError> {
    let (_session, me) = require_session_user(&state, &jar).await?;

    let row: FriendshipRow = sqlx::query_as("SELECT * FROM friendships WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::not_found("NOT_FOUND", "Friendship not found"))?;

    if row.requester_id != me.id && row.addressee_id != me.id {
        return Err(AppError::forbidden(
            "FORBIDDEN",
            "You are not a party to this friendship",
        ));
    }

    sqlx::query("DELETE FROM friendships WHERE id = ?")
        .bind(&row.id)
        .execute(&state.pool)
        .await?;

    Ok(StatusCode::NO_CONTENT)
}
