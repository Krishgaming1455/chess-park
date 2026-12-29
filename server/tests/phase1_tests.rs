use axum::{
    body::Body,
    extract::ConnectInfo,
    http::{header, Request, StatusCode},
    routing::get,
    Router,
};
use chess_park_server::{
    config::Config, database::init_pool, middleware::client_ip::ClientIp, routes::build_router,
    AppState,
};
use http_body_util::BodyExt;
use serde_json::Value;
use std::net::SocketAddr;
use tower::ServiceExt;

async fn setup_app(config: Config) -> (Router, AppState) {
    let pool = init_pool(&config.database_url)
        .await
        .expect("init_pool should succeed");
    let state = AppState::new(config, pool);
    let router = build_router(state.clone());
    (router, state)
}

async fn read_json(res: axum::response::Response) -> Value {
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

fn extract_session_cookie(res: &axum::response::Response) -> Option<String> {
    res.headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .find(|s| s.starts_with("cp_session="))
        .and_then(|s| s.split(';').next())
        .map(|kv| kv.to_string())
}

#[tokio::test]
async fn test_health_endpoint() {
    let (app, _) = setup_app(Config::for_test()).await;
    let res = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();

    assert_eq!(res.status(), StatusCode::OK);
    let body = read_json(res).await;
    assert_eq!(body["status"], "ok");
    assert_eq!(body["db"], "ok");
    assert_eq!(body["version"], "0.1.0");
}

#[tokio::test]
async fn test_guest_auth_and_token_rotation() {
    let (app, state) = setup_app(Config::for_test()).await;

    // 1. First GET /api/v1/me creates guest and sets cp_session cookie
    let res1 = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/me")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res1.status(), StatusCode::OK);

    let set_cookie_hdr = res1
        .headers()
        .get(header::SET_COOKIE)
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    assert!(set_cookie_hdr.contains("HttpOnly"));
    assert!(set_cookie_hdr.contains("SameSite=Lax"));
    assert!(set_cookie_hdr.contains("Max-Age=15552000"));

    let cookie1 = extract_session_cookie(&res1).unwrap();
    let user1 = read_json(res1).await;
    assert_eq!(user1["isClaimed"], false);
    let user_id = user1["id"].as_str().unwrap().to_string();

    // 2. Second GET /api/v1/me with cookie returns same guest
    let res2 = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/me")
                .header(header::COOKIE, &cookie1)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res2.status(), StatusCode::OK);
    let user2 = read_json(res2).await;
    assert_eq!(user2["id"], user_id);

    // 3. Backdate rotated_at by 25 hours to trigger periodic token rotation
    let old_rotated = (chrono::Utc::now() - chrono::Duration::hours(25)).to_rfc3339();
    sqlx::query("UPDATE sessions SET rotated_at = ? WHERE user_id = ?")
        .bind(&old_rotated)
        .bind(&user_id)
        .execute(&state.pool)
        .await
        .unwrap();

    let res3 = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/me")
                .header(header::COOKIE, &cookie1)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res3.status(), StatusCode::OK);
    let cookie2 = extract_session_cookie(&res3).expect("should rotate and set new cookie");
    assert_ne!(cookie1, cookie2);
    let user3 = read_json(res3).await;
    assert_eq!(user3["id"], user_id);

    // 4. Old cookie still works during the 5-minute grace window (prevents concurrent-tab logout)
    let res_grace = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/me")
                .header(header::COOKIE, &cookie1)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_grace.status(), StatusCode::OK);
    let user_grace = read_json(res_grace).await;
    assert_eq!(user_grace["id"], user_id);

    // 5. Once the grace window expires, old cookie is invalid and creates a different guest
    let expired_grace = (chrono::Utc::now() - chrono::Duration::minutes(1)).to_rfc3339();
    sqlx::query("UPDATE sessions SET prev_token_expires_at = ? WHERE user_id = ?")
        .bind(&expired_grace)
        .bind(&user_id)
        .execute(&state.pool)
        .await
        .unwrap();

    let res4 = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/me")
                .header(header::COOKIE, &cookie1)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res4.status(), StatusCode::OK);
    let user4 = read_json(res4).await;
    assert_ne!(user4["id"], user_id);
}

#[tokio::test]
async fn test_claim_login_and_logout() {
    let (app, _) = setup_app(Config::for_test()).await;

    // Create guest
    let res_me = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/me")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let guest_cookie = extract_session_cookie(&res_me).unwrap();
    let guest_profile = read_json(res_me).await;
    let guest_id = guest_profile["id"].as_str().unwrap().to_string();

    // Claim account
    let res_claim = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/claim")
                .header(header::ORIGIN, "http://127.0.0.1:8080")
                .header(header::COOKIE, &guest_cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    r#"{"username":"MagnusTest_1","password":"supersecret123"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_claim.status(), StatusCode::OK);
    let claimed_cookie = extract_session_cookie(&res_claim).unwrap();
    assert_ne!(claimed_cookie, guest_cookie);
    let claimed = read_json(res_claim).await;
    assert_eq!(claimed["id"], guest_id);
    assert_eq!(claimed["username"], "MagnusTest_1");
    assert_eq!(claimed["isClaimed"], true);

    // Logout
    let res_logout = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/logout")
                .header(header::ORIGIN, "http://127.0.0.1:8080")
                .header(header::COOKIE, &claimed_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_logout.status(), StatusCode::NO_CONTENT);

    // Wrong password login -> 401
    let res_bad_login = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/login")
                .header(header::ORIGIN, "http://127.0.0.1:8080")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    r#"{"username":"magnustest_1","password":"wrongpassword"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_bad_login.status(), StatusCode::UNAUTHORIZED);

    // Correct password login (case-insensitive username) -> 200 + new cookie
    let res_login = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/login")
                .header(header::ORIGIN, "http://127.0.0.1:8080")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    r#"{"username":"magnustest_1","password":"supersecret123"}"#,
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_login.status(), StatusCode::OK);
    assert!(extract_session_cookie(&res_login).is_some());
    let logged_in = read_json(res_login).await;
    assert_eq!(logged_in["id"], guest_id);
    assert_eq!(logged_in["isClaimed"], true);
}

#[tokio::test]
async fn test_origin_check_middleware() {
    let (app, _) = setup_app(Config::for_test()).await;

    // Missing Origin on POST -> 403 ORIGIN_MISMATCH
    let res_missing = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/logout")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_missing.status(), StatusCode::FORBIDDEN);
    let body_missing = read_json(res_missing).await;
    assert_eq!(body_missing["error"]["code"], "ORIGIN_MISMATCH");

    // Bad Origin on POST -> 403 ORIGIN_MISMATCH
    let res_bad = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/logout")
                .header(header::ORIGIN, "https://evil.example.com")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_bad.status(), StatusCode::FORBIDDEN);

    // Bad Origin on /ws -> 403 ORIGIN_MISMATCH
    let res_ws = app
        .clone()
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/ws")
                .header(header::ORIGIN, "https://evil.example.com")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_ws.status(), StatusCode::FORBIDDEN);

    // Allowed Origin on POST -> passes middleware (204)
    let res_ok = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/auth/logout")
                .header(header::ORIGIN, "http://localhost:8080")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_ok.status(), StatusCode::NO_CONTENT);
}

async fn ip_echo_handler(ClientIp(ip): ClientIp) -> String {
    ip.to_string()
}

#[tokio::test]
async fn test_client_ip_extractor() {
    let pool = init_pool("sqlite::memory:").await.unwrap();

    // 1. Loopback peer + TRUST_PROXY_LOOPBACK=true -> trusts CF-Connecting-IP
    let state_trust = AppState::new(Config::for_test(), pool.clone());
    let ip_router_trust = Router::new()
        .route("/ip", get(ip_echo_handler))
        .with_state(state_trust);

    let mut req1 = Request::builder()
        .uri("/ip")
        .header("cf-connecting-ip", "203.0.113.42")
        .body(Body::empty())
        .unwrap();
    req1.extensions_mut()
        .insert(ConnectInfo("127.0.0.1:12345".parse::<SocketAddr>().unwrap()));
    let res1 = ip_router_trust.clone().oneshot(req1).await.unwrap();
    let text1 = String::from_utf8(res1.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
    assert_eq!(text1, "203.0.113.42");

    // 2. IPv6 loopback peer + TRUST_PROXY_LOOPBACK=true -> trusts CF-Connecting-IP
    let mut req2 = Request::builder()
        .uri("/ip")
        .header("cf-connecting-ip", "198.51.100.7")
        .body(Body::empty())
        .unwrap();
    req2.extensions_mut()
        .insert(ConnectInfo("[::1]:12345".parse::<SocketAddr>().unwrap()));
    let res2 = ip_router_trust.clone().oneshot(req2).await.unwrap();
    let text2 = String::from_utf8(res2.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
    assert_eq!(text2, "198.51.100.7");

    // 3. Non-loopback peer + TRUST_PROXY_LOOPBACK=true -> ignores CF-Connecting-IP
    let mut req3 = Request::builder()
        .uri("/ip")
        .header("cf-connecting-ip", "203.0.113.42")
        .body(Body::empty())
        .unwrap();
    req3.extensions_mut()
        .insert(ConnectInfo("192.0.2.10:12345".parse::<SocketAddr>().unwrap()));
    let res3 = ip_router_trust.oneshot(req3).await.unwrap();
    let text3 = String::from_utf8(res3.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
    assert_eq!(text3, "192.0.2.10");

    // 4. Loopback peer + TRUST_PROXY_LOOPBACK=false -> ignores CF-Connecting-IP
    let mut cfg_no_trust = Config::for_test();
    cfg_no_trust.trust_proxy_loopback = false;
    let state_no_trust = AppState::new(cfg_no_trust, pool);
    let ip_router_no_trust = Router::new()
        .route("/ip", get(ip_echo_handler))
        .with_state(state_no_trust);

    let mut req4 = Request::builder()
        .uri("/ip")
        .header("cf-connecting-ip", "203.0.113.42")
        .body(Body::empty())
        .unwrap();
    req4.extensions_mut()
        .insert(ConnectInfo("127.0.0.1:12345".parse::<SocketAddr>().unwrap()));
    let res4 = ip_router_no_trust.oneshot(req4).await.unwrap();
    let text4 = String::from_utf8(res4.into_body().collect().await.unwrap().to_bytes().to_vec()).unwrap();
    assert_eq!(text4, "127.0.0.1");
}

#[tokio::test]
async fn test_spa_fallback_and_api_404() {
    let temp_dir = std::env::temp_dir().join(format!("chess_park_spa_test_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let index_html = "<!doctype html><html><body>Chess Park SPA</body></html>";
    std::fs::write(temp_dir.join("index.html"), index_html).unwrap();

    let mut cfg = Config::for_test();
    cfg.static_dir = temp_dir.to_string_lossy().to_string();
    let (app, _) = setup_app(cfg).await;

    // Direct GET to SPA client route returns 200 OK + text/html
    let res_spa = app
        .clone()
        .oneshot(Request::builder().uri("/bot").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(res_spa.status(), StatusCode::OK);
    let content_type = res_spa
        .headers()
        .get(header::CONTENT_TYPE)
        .unwrap()
        .to_str()
        .unwrap();
    assert!(content_type.starts_with("text/html"));
    let body_spa = String::from_utf8(
        res_spa
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .to_vec(),
    )
    .unwrap();
    assert_eq!(body_spa, index_html);

    // Unknown API path stays 404 Not Found
    let res_api = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/does-not-exist")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_api.status(), StatusCode::NOT_FOUND);

    // Missing asset under /assets/ stays 404 Not Found
    let res_asset = app
        .oneshot(
            Request::builder()
                .uri("/assets/missing.js")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res_asset.status(), StatusCode::NOT_FOUND);

    let _ = std::fs::remove_dir_all(&temp_dir);
}
