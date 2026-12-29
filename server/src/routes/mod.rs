pub mod auth;
pub mod bots;
pub mod feedback;
pub mod friends;
pub mod health;
pub mod tournaments;
pub mod trainer;
pub mod tts;

use crate::{
    middleware::{client_ip::ClientIp, origin::origin_check},
    models::AppError,
    AppState,
};
use axum::{
    extract::{DefaultBodyLimit, Request, State},
    handler::Handler,
    http::{header, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Router,
};
use std::path::PathBuf;
use tower::ServiceExt;
use tower_http::{compression::CompressionLayer, services::ServeDir, trace::TraceLayer};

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
        .route(
            "/feedback",
            get(feedback::list_feedback)
                .post(feedback::create_feedback.layer(DefaultBodyLimit::max(3 * 1024 * 1024))),
        )
        .route("/feedback/:id/image", get(feedback::get_feedback_image))
        .route("/feedback/:id/resolve", post(feedback::resolve_feedback))
        .route("/feedback/:id/reopen", post(feedback::reopen_feedback))
        .merge(crate::game::router())
        .layer(middleware::from_fn_with_state(state.clone(), api_rate_limit))
        .layer(axum::Extension(std::sync::Arc::new(
            tokio::sync::Mutex::new(std::collections::HashMap::<
                std::net::IpAddr,
                (std::time::Instant, u32),
            >::new()),
        )))
        .fallback(api_not_found);

    Router::new()
        .route("/ws", get(crate::websocket::ws_handler))
        .nest("/api/v1", api_routes)
        .fallback(static_or_spa_fallback)
        .layer(middleware::from_fn_with_state(state.clone(), origin_check))
        .layer(middleware::from_fn(security_headers))
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

async fn security_headers(req: Request, next: Next) -> Response {
    let mut res = next.run(req).await;
    let headers = res.headers_mut();
    headers.entry(header::X_CONTENT_TYPE_OPTIONS).or_insert(HeaderValue::from_static("nosniff"));
    headers.entry(header::REFERRER_POLICY).or_insert(HeaderValue::from_static("no-referrer"));
    headers.entry(header::X_FRAME_OPTIONS).or_insert(HeaderValue::from_static("DENY"));
    // Report-only so WASM engines, QR canvas, inline styles, and Chess.com/Lichess imports are never broken
    headers
        .entry(header::HeaderName::from_static("content-security-policy-report-only"))
        .or_insert(HeaderValue::from_static(
            "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self' ws: wss: https://api.chess.com https://lichess.org https://explorer.lichess.ovh; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
        ));
    res
}

type ApiRateLimitMap = std::sync::Arc<
    tokio::sync::Mutex<std::collections::HashMap<std::net::IpAddr, (std::time::Instant, u32)>>,
>;

async fn api_rate_limit(
    State(state): State<AppState>,
    ClientIp(ip): ClientIp,
    axum::Extension(limiter): axum::Extension<ApiRateLimitMap>,
    req: Request,
    next: Next,
) -> Response {
    if req.uri().path() == "/health" {
        return next.run(req).await;
    }
    let max_rps = (state.config.rate_limit_rps.saturating_mul(3)).max(60);
    let window = std::time::Duration::from_secs(1);
    let allowed = {
        let mut map = limiter.lock().await;
        let now = std::time::Instant::now();
        if map.len() > 2048 {
            map.retain(|_, (started, _)| now.duration_since(*started) < window);
        }
        let entry = map.entry(ip).or_insert((now, 0));
        if now.duration_since(entry.0) >= window {
            *entry = (now, 1);
            true
        } else if entry.1 >= max_rps {
            false
        } else {
            entry.1 += 1;
            true
        }
    };
    if !allowed {
        return AppError::too_many_requests(
            "RATE_LIMITED",
            "Too many requests; please slow down",
        )
        .into_response();
    }
    next.run(req).await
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
        Ok(res) if res.status() != StatusCode::NOT_FOUND => {
            let mut resp = res.into_response();
            let cache_val = if path.starts_with("/assets/") {
                // Vite content-hashed assets are safe to cache permanently
                "public, max-age=31536000, immutable"
            } else if path == "/" || path == "/index.html" || path == "/version.json" {
                "no-cache"
            } else {
                "public, max-age=86400"
            };
            resp.headers_mut()
                .entry(header::CACHE_CONTROL)
                .or_insert(HeaderValue::from_static(cache_val));
            resp
        }
        Ok(_) | Err(_) => {
            if (method == Method::GET || method == Method::HEAD) && !path.starts_with("/assets/") {
                let index_path = static_dir.join("index.html");
                if let Ok(bytes) = tokio::fs::read(&index_path).await {
                    return (
                        StatusCode::OK,
                        [
                            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
                            (header::CACHE_CONTROL, "no-cache"),
                        ],
                        bytes,
                    )
                        .into_response();
                }
            }
            StatusCode::NOT_FOUND.into_response()
        }
    }
}
