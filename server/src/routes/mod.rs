pub mod auth;
pub mod bots;
pub mod friends;
pub mod health;
pub mod tournaments;
pub mod trainer;
pub mod tts;

use crate::{middleware::origin::origin_check, models::AppError, AppState};
use axum::{
    extract::{DefaultBodyLimit, Request, State},
    handler::Handler,
    http::{header, Method, StatusCode},
    middleware,
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Router,
};
use std::path::PathBuf;
use tower::ServiceExt;
use tower_http::{services::ServeDir, trace::TraceLayer};

pub fn build_router(state: AppState) -> Router {
    let api_routes = Router::new()
        .route("/health", get(health::health))
        .route("/me", get(auth::me))
        .route("/me/linked-profiles", post(auth::update_linked_profiles))
        .route("/auth/claim", post(auth::claim))
        .route("/auth/login", post(auth::login))
        .route("/auth/logout", post(auth::logout))
        .route(
            "/auth/handoff",
            post(auth::create_handoff).layer(DefaultBodyLimit::max(4 * 1024)),
        )
        .route(
            "/auth/handoff/redeem",
            post(auth::redeem_handoff).layer(DefaultBodyLimit::max(4 * 1024)),
        )
        .route("/friends", get(friends::list_friends))
        .route("/friends/request", post(friends::send_friend_request))
        .route("/friends/:id/accept", post(friends::accept_friend_request))
        .route("/friends/:id/decline", post(friends::decline_friend_request))
        .route("/friends/:id", delete(friends::delete_friendship))
        .route(
            "/tournaments",
            get(tournaments::list_tournaments).post(tournaments::create_tournament),
        )
        .route(
            "/tournaments/:id",
            get(tournaments::get_tournament).delete(tournaments::delete_tournament),
        )
        .route("/tournaments/:id/join", post(tournaments::join_tournament))
        .route("/tournaments/:id/leave", post(tournaments::leave_tournament))
        .route("/tournaments/:id/start", post(tournaments::start_tournament))
        .route(
            "/tournaments/:id/matches/:match_id/skip",
            post(tournaments::skip_tournament_match),
        )
        .route(
            "/tournaments/:id/matches/:match_id/bot-result",
            post(tournaments::submit_bot_match_result),
        )
        .route(
            "/tournaments/:id/matches/:match_id/bot-state",
            get(tournaments::get_bot_match_state).post(
                tournaments::update_bot_match_state.layer(DefaultBodyLimit::max(32 * 1024)),
            ),
        )
        .route("/bots/engines", get(bots::get_bot_engines))
        .route(
            "/bots/patricia/move",
            post(bots::patricia_move).layer(DefaultBodyLimit::max(32 * 1024)),
        )
        .route("/tts/voices", get(tts::get_voices))
        .route("/tts", get(tts::synthesize))
        .route(
            "/trainer/community-puzzles",
            get(trainer::list_community_puzzles).post(
                trainer::contribute_community_puzzles.layer(DefaultBodyLimit::max(64 * 1024)),
            ),
        )
        .merge(crate::game::router())
        .fallback(api_not_found);

    Router::new()
        .route("/ws", get(crate::websocket::ws_handler))
        .nest("/api/v1", api_routes)
        .fallback(static_or_spa_fallback)
        .layer(middleware::from_fn_with_state(state.clone(), origin_check))
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

async fn api_not_found() -> impl IntoResponse {
    AppError::not_found("NOT_FOUND", "API endpoint not found")
}

async fn static_or_spa_fallback(State(state): State<AppState>, req: Request) -> Response {
    let path = req.uri().path().to_string();
    let method = req.method().clone();

    if path.starts_with("/api/") || path == "/api" {
        return api_not_found().await.into_response();
    }

    let static_dir = PathBuf::from(&state.config.static_dir);
    let serve_dir = ServeDir::new(&static_dir);

    match serve_dir.oneshot(req).await {
        Ok(res) if res.status() != StatusCode::NOT_FOUND => res.into_response(),
        Ok(_) | Err(_) => {
            if (method == Method::GET || method == Method::HEAD) && !path.starts_with("/assets/") {
                let index_path = static_dir.join("index.html");
                if let Ok(bytes) = tokio::fs::read(&index_path).await {
                    return (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
                        bytes,
                    )
                        .into_response();
                }
            }
            StatusCode::NOT_FOUND.into_response()
        }
    }
}
