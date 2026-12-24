use crate::{models::AppError, AppState};
use axum::{
    extract::{Request, State},
    http::{header, Method},
    middleware::Next,
    response::{IntoResponse, Response},
};

pub async fn origin_check(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    let path = req.uri().path();
    let is_ws = path == "/ws";
    let is_state_changing = matches!(
        *req.method(),
        Method::POST | Method::PUT | Method::PATCH | Method::DELETE
    );

    if is_ws || is_state_changing {
        let origin = req
            .headers()
            .get(header::ORIGIN)
            .and_then(|v| v.to_str().ok())
            .map(|s| s.trim().trim_end_matches('/'));

        let allowed = state.config.allowed_origins();
        let valid = origin.is_some_and(|o| allowed.iter().any(|a| a == o));

        if !valid {
            return AppError::forbidden(
                "ORIGIN_MISMATCH",
                "Missing or disallowed Origin header",
            )
            .into_response();
        }
    }

    next.run(req).await
}
