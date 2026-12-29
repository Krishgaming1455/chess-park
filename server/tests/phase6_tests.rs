use axum::{
    body::Body,
    extract::ConnectInfo,
    http::{header, Request, StatusCode},
    Router,
};
use chess_park_server::{
    config::Config, database::init_pool, routes::build_router, AppState,
};
use futures_util::{SinkExt, StreamExt};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::{net::SocketAddr, time::Duration};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, Message as WsMessage},
    MaybeTlsStream, WebSocketStream,
};
use tower::ServiceExt;

type WsStream = WebSocketStream<MaybeTlsStream<TcpStream>>;

async fn spawn_server(config: Config) -> (SocketAddr, Router, AppState) {
    let pool = init_pool(&config.database_url)
        .await
        .expect("init_pool should succeed");
    let state = AppState::new(config, pool);
    let router = build_router(state.clone());

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server_router = router.clone();
    tokio::spawn(async move {
        axum::serve(
            listener,
            server_router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });

    (addr, router, state)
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

async fn read_json(res: axum::response::Response) -> Value {
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap_or(Value::Null)
}

async fn create_guest_with_ip(app: &Router, ip: &str) -> (String, Value) {
    let mut req = Request::builder()
        .uri("/api/v1/me")
        .header("cf-connecting-ip", ip)
        .body(Body::empty())
        .unwrap();
    req.extensions_mut()
        .insert(ConnectInfo("127.0.0.1:12345".parse::<SocketAddr>().unwrap()));

    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let cookie = extract_session_cookie(&res).unwrap();
    let profile = read_json(res).await;
    (cookie, profile)
}

async fn post_json(app: &Router, uri: &str, cookie: &str, body: Value) -> (StatusCode, Value) {
    let mut req = Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::ORIGIN, "http://127.0.0.1:8080")
        .header(header::COOKIE, cookie)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    req.extensions_mut()
        .insert(ConnectInfo("127.0.0.1:12345".parse::<SocketAddr>().unwrap()));

    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let json = read_json(res).await;
    (status, json)
}

async fn get_json(app: &Router, uri: &str) -> (StatusCode, Value) {
    let mut req = Request::builder()
        .method("GET")
        .uri(uri)
        .body(Body::empty())
        .unwrap();
    req.extensions_mut()
        .insert(ConnectInfo("127.0.0.1:12345".parse::<SocketAddr>().unwrap()));

    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let json = read_json(res).await;
    (status, json)
}

async fn get_json_with_cookie(app: &Router, uri: &str, cookie: &str) -> (StatusCode, Value) {
    let mut req = Request::builder()
        .method("GET")
        .uri(uri)
        .header(header::COOKIE, cookie)
        .body(Body::empty())
        .unwrap();
    req.extensions_mut()
        .insert(ConnectInfo("127.0.0.1:12345".parse::<SocketAddr>().unwrap()));

    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let json = read_json(res).await;
    (status, json)
}

async fn connect_ws(addr: SocketAddr, cookie: &str) -> WsStream {
    let url = format!("ws://{addr}/ws");
    let mut req = url.into_client_request().unwrap();
    req.headers_mut()
        .insert(header::ORIGIN, "http://127.0.0.1:8080".parse().unwrap());
    req.headers_mut()
        .insert(header::COOKIE, cookie.parse().unwrap());
    let (stream, _) = connect_async(req).await.unwrap();
    stream
}

async fn ws_send(ws: &mut WsStream, msg: Value) {
    ws.send(WsMessage::Text(msg.to_string())).await.unwrap();
}

async fn ws_recv_until<F>(ws: &mut WsStream, mut pred: F) -> Value
where
    F: FnMut(&Value) -> bool,
{
    for _ in 0..25 {
        let frame = tokio::time::timeout(Duration::from_secs(5), ws.next())
            .await
            .expect("ws recv timeout")
            .expect("ws ended")
            .expect("ws error");
        if let WsMessage::Text(txt) = frame {
            let v: Value = serde_json::from_str(&txt).unwrap();
            if pred(&v) {
                return v;
            }
        }
    }
    panic!("did not receive matching WS message");
}

#[tokio::test]
async fn test_bot_game_persistence_and_validation() {
    let (_addr, app, _state) = spawn_server(Config::for_test()).await;
    let (cookie, user) = create_guest_with_ip(&app, "203.0.113.1").await;
    let username = user["username"].as_str().unwrap();

    // 1. Valid bot game -> 201 Created
    let (status, created) = post_json(
        &app,
        "/api/v1/games/bot",
        &cookie,
        json!({
            "playerColor": "white",
            "botLevel": 3,
            "timeControl": "10+0",
            "result": "1-0",
            "termination": "resignation",
            "moves": ["e2e4", "e7e5", "g1f3", "b8c6"]
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let game_id = created["gameId"].as_str().unwrap().to_string();

    // 2. Bot games are visible/reviewable by default, with player identity anonymized until shared
    let (anon_status, anon_detail) = get_json(&app, &format!("/api/v1/games/{game_id}")).await;
    assert_eq!(anon_status, StatusCode::OK);
    assert_eq!(anon_detail["white"]["username"], "Anonymous");
    assert!(anon_detail["white"]["id"].is_null());
    assert!(anon_detail["white"]["rating"].is_null());
    assert_eq!(anon_detail["black"]["isBot"], true);
    assert!(anon_detail["pgn"].as_str().unwrap().contains("[White \"Anonymous\"]"));
    assert!(!anon_detail["pgn"].as_str().unwrap().contains(username));

    let (lobby_status, lobby) = get_json(&app, "/api/v1/lobby").await;
    assert_eq!(lobby_status, StatusCode::OK);
    let lobby_game = lobby["recentGames"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["gameId"] == game_id)
        .expect("unshared bot game should appear in lobby recent games");
    assert_eq!(lobby_game["white"]["username"], "Anonymous");
    assert!(lobby_game["white"]["id"].is_null());

    let (status, detail) =
        get_json_with_cookie(&app, &format!("/api/v1/games/{game_id}"), &cookie).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(detail["opponentType"], "bot");
    assert_eq!(detail["botLevel"], 3);
    assert_eq!(detail["rated"], false);
    assert_eq!(detail["white"]["username"], username);
    assert_eq!(detail["black"]["isBot"], true);
    assert_eq!(detail["moves"].as_array().unwrap().len(), 4);

    // 3. Hidden on public profile until shared, visible on owner's own profile
    let (status, anon_profile) = get_json(&app, &format!("/api/v1/users/{username}")).await;
    assert_eq!(status, StatusCode::OK);
    assert!(anon_profile["recentGames"].as_array().unwrap().is_empty());

    let (status, profile) =
        get_json_with_cookie(&app, &format!("/api/v1/users/{username}"), &cookie).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(profile["ratings"]["rapid"], 1200);
    let recent = profile["recentGames"].as_array().unwrap();
    assert!(recent.iter().any(|g| g["gameId"] == game_id && g["opponentType"] == "bot" && g["rated"] == false));

    // 3b. Sharing reveals player identity on game detail, lobby, and public profile
    let (share_status, share_body) = post_json(
        &app,
        &format!("/api/v1/games/{game_id}/share"),
        &cookie,
        json!({ "shared": true }),
    )
    .await;
    assert_eq!(share_status, StatusCode::OK);
    assert_eq!(share_body["isShared"], true);
    let (shared_anon_status, shared_detail) =
        get_json(&app, &format!("/api/v1/games/{game_id}")).await;
    assert_eq!(shared_anon_status, StatusCode::OK);
    assert_eq!(shared_detail["white"]["username"], username);
    let (_, shared_profile) = get_json(&app, &format!("/api/v1/users/{username}")).await;
    assert!(shared_profile["recentGames"]
        .as_array()
        .unwrap()
        .iter()
        .any(|g| g["gameId"] == game_id && g["white"]["username"] == username));

    // 4. Rejects illegal move with Shakmaty
    let (status, err) = post_json(
        &app,
        "/api/v1/games/bot",
        &cookie,
        json!({
            "playerColor": "white",
            "botLevel": 2,
            "timeControl": "5+0",
            "result": "1-0",
            "termination": "resignation",
            "moves": ["e2e5"]
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(err["error"]["code"], "ILLEGAL_MOVE");

    // 5. Rejects > 500 plies
    let too_many_moves: Vec<&str> = vec!["g1f3"; 501];
    let (status, err_ply) = post_json(
        &app,
        "/api/v1/games/bot",
        &cookie,
        json!({
            "playerColor": "white",
            "botLevel": 2,
            "timeControl": "5+0",
            "result": "1/2-1/2",
            "termination": "draw_agreement",
            "moves": too_many_moves
        }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(err_ply["error"]["code"], "TOO_MANY_MOVES");

    // 6. Enforces 64 KB body limit
    let huge_padding = "a".repeat(70 * 1024);
    let (status, _) = post_json(
        &app,
        "/api/v1/games/bot",
        &cookie,
        json!({
            "playerColor": "white",
            "botLevel": 1,
            "timeControl": "5+0",
            "result": "1-0",
            "termination": huge_padding,
            "moves": ["e2e4"]
        }),
    )
    .await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn test_rating_integrity_sub_two_plies_and_daily_pair_cap() {
    let mut cfg = Config::for_test();
    cfg.max_rated_games_same_pair_per_day = 2;
    cfg.max_rated_games_same_ip_per_day = 10;

    let (addr, app, state) = spawn_server(cfg).await;
    let (cookie_w, user_w) = create_guest_with_ip(&app, "203.0.113.10").await;
    let (cookie_b, user_b) = create_guest_with_ip(&app, "203.0.113.11").await;
    let white_id = user_w["id"].as_str().unwrap().to_string();
    let black_id = user_b["id"].as_str().unwrap().to_string();

    let mut ws_w = connect_ws(addr, &cookie_w).await;
    let mut ws_b = connect_ws(addr, &cookie_b).await;

    // Helper to create & accept a 3+0 rated challenge
    async fn start_rated_game(
        app: &Router,
        cookie_w: &str,
        cookie_b: &str,
        ws_w: &mut WsStream,
        ws_b: &mut WsStream,
    ) -> String {
        let (st, ch) = post_json(
            app,
            "/api/v1/challenges",
            cookie_w,
            json!({
                "timeControl": "3+0",
                "rated": true,
                "colorPref": "white",
                "isPublic": true
            }),
        )
        .await;
        assert_eq!(st, StatusCode::CREATED);
        let ch_id = ch["id"].as_str().unwrap();

        let (st, acc) = post_json(
            app,
            &format!("/api/v1/challenges/{ch_id}/accept"),
            cookie_b,
            json!({}),
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let game_id = acc["gameId"].as_str().unwrap().to_string();

        ws_send(ws_w, json!({ "type": "game:join", "gameId": game_id })).await;
        let _ = ws_recv_until(ws_w, |m| m["type"] == "game:state").await;
        ws_send(ws_b, json!({ "type": "game:join", "gameId": game_id })).await;
        let _ = ws_recv_until(ws_b, |m| m["type"] == "game:state").await;
        game_id
    }

    // 1. Game with < 2 plies (only 1 move then resign) must NOT alter ratings
    let g_short = start_rated_game(&app, &cookie_w, &cookie_b, &mut ws_w, &mut ws_b).await;
    ws_send(
        &mut ws_w,
        json!({ "type": "game:move", "gameId": g_short, "uci": "e2e4", "seq": 0 }),
    )
    .await;
    let _ = ws_recv_until(&mut ws_w, |m| m["type"] == "game:move_accepted").await;
    let _ = ws_recv_until(&mut ws_b, |m| m["type"] == "game:move_accepted").await;

    ws_send(&mut ws_w, json!({ "type": "game:resign", "gameId": g_short })).await;
    let ended_short = ws_recv_until(&mut ws_w, |m| m["type"] == "game:ended").await;
    let _ = ws_recv_until(&mut ws_b, |m| m["type"] == "game:ended").await;
    assert!(ended_short.get("whiteRatingAfter").is_none() || ended_short["whiteRatingAfter"].is_null());

    let rated_flag: i64 = sqlx::query_scalar("SELECT rated FROM games WHERE id = ?")
        .bind(&g_short)
        .fetch_one(&state.pool)
        .await
        .unwrap();
    assert_eq!(rated_flag, 0, "sub-2-ply game must be persisted as unrated");

    // 2. Play 2 valid rated games (>= 2 plies): ratings should change
    for _ in 0..2 {
        let gid = start_rated_game(&app, &cookie_w, &cookie_b, &mut ws_w, &mut ws_b).await;
        ws_send(&mut ws_w, json!({ "type": "game:move", "gameId": gid, "uci": "e2e4", "seq": 0 })).await;
        let _ = ws_recv_until(&mut ws_w, |m| m["type"] == "game:move_accepted").await;
        let _ = ws_recv_until(&mut ws_b, |m| m["type"] == "game:move_accepted").await;

        ws_send(&mut ws_b, json!({ "type": "game:move", "gameId": gid, "uci": "e7e5", "seq": 1 })).await;
        let _ = ws_recv_until(&mut ws_w, |m| m["type"] == "game:move_accepted").await;
        let _ = ws_recv_until(&mut ws_b, |m| m["type"] == "game:move_accepted").await;

        ws_send(&mut ws_b, json!({ "type": "game:resign", "gameId": gid })).await;
        let _ = ws_recv_until(&mut ws_w, |m| m["type"] == "game:ended").await;
        let _ = ws_recv_until(&mut ws_b, |m| m["type"] == "game:ended").await;
    }

    let w_rating_after_2: i64 = sqlx::query_scalar("SELECT rating_blitz FROM users WHERE id = ?")
        .bind(&white_id)
        .fetch_one(&state.pool)
        .await
        .unwrap();
    let b_rating_after_2: i64 = sqlx::query_scalar("SELECT rating_blitz FROM users WHERE id = ?")
        .bind(&black_id)
        .fetch_one(&state.pool)
        .await
        .unwrap();
    assert!(w_rating_after_2 > 1200);
    assert!(b_rating_after_2 < 1200);

    // 3. 3rd rated challenge between same pair exceeds MAX_RATED_GAMES_SAME_PAIR_PER_DAY (2) -> runs unrated!
    let g_capped = start_rated_game(&app, &cookie_w, &cookie_b, &mut ws_w, &mut ws_b).await;
    ws_send(&mut ws_w, json!({ "type": "game:move", "gameId": g_capped, "uci": "e2e4", "seq": 0 })).await;
    let _ = ws_recv_until(&mut ws_w, |m| m["type"] == "game:move_accepted").await;
    let _ = ws_recv_until(&mut ws_b, |m| m["type"] == "game:move_accepted").await;

    ws_send(&mut ws_b, json!({ "type": "game:move", "gameId": g_capped, "uci": "e7e5", "seq": 1 })).await;
    let _ = ws_recv_until(&mut ws_w, |m| m["type"] == "game:move_accepted").await;
    let _ = ws_recv_until(&mut ws_b, |m| m["type"] == "game:move_accepted").await;

    ws_send(&mut ws_b, json!({ "type": "game:resign", "gameId": g_capped })).await;
    let ended_capped = ws_recv_until(&mut ws_w, |m| m["type"] == "game:ended").await;
    let _ = ws_recv_until(&mut ws_b, |m| m["type"] == "game:ended").await;
    assert!(ended_capped.get("whiteRatingAfter").is_none() || ended_capped["whiteRatingAfter"].is_null());

    let capped_rated_flag: i64 = sqlx::query_scalar("SELECT rated FROM games WHERE id = ?")
        .bind(&g_capped)
        .fetch_one(&state.pool)
        .await
        .unwrap();
    assert_eq!(capped_rated_flag, 0, "game exceeding daily pair cap must be unrated");

    let w_rating_after_3: i64 = sqlx::query_scalar("SELECT rating_blitz FROM users WHERE id = ?")
        .bind(&white_id)
        .fetch_one(&state.pool)
        .await
        .unwrap();
    let b_rating_after_3: i64 = sqlx::query_scalar("SELECT rating_blitz FROM users WHERE id = ?")
        .bind(&black_id)
        .fetch_one(&state.pool)
        .await
        .unwrap();
    assert_eq!(w_rating_after_3, w_rating_after_2);
    assert_eq!(b_rating_after_3, b_rating_after_2);
}
