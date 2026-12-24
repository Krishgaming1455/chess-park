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
    tungstenite::{client::IntoClientRequest, Error as WsError, Message as WsMessage},
    MaybeTlsStream, WebSocketStream,
};
use tower::ServiceExt;

type WsStream = WebSocketStream<MaybeTlsStream<TcpStream>>;

async fn spawn_test_server() -> (SocketAddr, Router, AppState) {
    let pool = init_pool("sqlite::memory:")
        .await
        .expect("init_pool should succeed");
    let state = AppState::new(Config::for_test(), pool);
    let router = build_router(state.clone());

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind ephemeral port");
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
    serde_json::from_slice(&bytes).unwrap()
}

async fn create_guest(app: &Router) -> (String, Value) {
    let mut req = Request::builder()
        .uri("/api/v1/me")
        .body(Body::empty())
        .unwrap();
    req.extensions_mut()
        .insert(ConnectInfo("127.0.0.1:12345".parse::<SocketAddr>().unwrap()));

    let res = app.clone().oneshot(req).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let cookie = extract_session_cookie(&res).expect("cp_session cookie");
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

async fn get_json(app: &Router, uri: &str, cookie: Option<&str>) -> (StatusCode, Value) {
    let mut builder = Request::builder().method("GET").uri(uri);
    if let Some(c) = cookie {
        builder = builder.header(header::COOKIE, c);
    }
    let mut req = builder.body(Body::empty()).unwrap();
    req.extensions_mut()
        .insert(ConnectInfo("127.0.0.1:12345".parse::<SocketAddr>().unwrap()));

    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let json = read_json(res).await;
    (status, json)
}

async fn connect_ws(addr: SocketAddr, cookie: Option<&str>, origin: Option<&str>) -> Result<WsStream, WsError> {
    let url = format!("ws://{addr}/ws");
    let mut req = url.into_client_request().unwrap();
    if let Some(o) = origin {
        req.headers_mut()
            .insert(header::ORIGIN, o.parse().unwrap());
    }
    if let Some(c) = cookie {
        req.headers_mut()
            .insert(header::COOKIE, c.parse().unwrap());
    }
    let (stream, _) = connect_async(req).await?;
    Ok(stream)
}

async fn ws_send(ws: &mut WsStream, msg: Value) {
    ws.send(WsMessage::Text(msg.to_string()))
        .await
        .expect("ws send should succeed");
}

async fn ws_recv_json(ws: &mut WsStream) -> Value {
    let timeout = Duration::from_secs(5);
    loop {
        let frame = tokio::time::timeout(timeout, ws.next())
            .await
            .expect("ws recv timed out")
            .expect("ws stream ended")
            .expect("ws frame error");
        match frame {
            WsMessage::Text(txt) => return serde_json::from_str(&txt).unwrap(),
            WsMessage::Ping(_) | WsMessage::Pong(_) => continue,
            other => panic!("unexpected WS frame: {other:?}"),
        }
    }
}

async fn ws_recv_until<F>(ws: &mut WsStream, mut pred: F) -> Value
where
    F: FnMut(&Value) -> bool,
{
    for _ in 0..20 {
        let msg = ws_recv_json(ws).await;
        if pred(&msg) {
            return msg;
        }
    }
    panic!("did not receive matching WS message within 20 frames");
}

#[tokio::test]
async fn test_ws_full_game_fools_mate_and_persistence() {
    let (addr, app, state) = spawn_test_server().await;

    let (cookie_w, user_w) = create_guest(&app).await;
    let (cookie_b, user_b) = create_guest(&app).await;
    assert_ne!(user_w["id"], user_b["id"]);

    // 1. White creates a 3+0 rated challenge with colorPref = "white"
    let (status, challenge) = post_json(
        &app,
        "/api/v1/challenges",
        &cookie_w,
        json!({
            "timeControl": "3+0",
            "rated": true,
            "colorPref": "white",
            "isPublic": true
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let challenge_id = challenge["id"].as_str().unwrap().to_string();

    // 2. Black accepts the challenge
    let (status, accept_res) = post_json(
        &app,
        &format!("/api/v1/challenges/{challenge_id}/accept"),
        &cookie_b,
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let game_id = accept_res["gameId"].as_str().unwrap().to_string();

    // 3. Both players connect via WebSocket and join the game
    let mut ws_w = connect_ws(addr, Some(&cookie_w), Some("http://127.0.0.1:8080"))
        .await
        .expect("white ws connect");
    let mut ws_b = connect_ws(addr, Some(&cookie_b), Some("http://127.0.0.1:8080"))
        .await
        .expect("black ws connect");

    ws_send(&mut ws_w, json!({ "type": "game:join", "gameId": game_id })).await;
    let state_w = ws_recv_until(&mut ws_w, |m| m["type"] == "game:state").await;
    assert_eq!(state_w["state"]["gameId"], game_id);
    assert_eq!(state_w["state"]["yourColor"], "white");
    assert_eq!(state_w["state"]["status"], "active");
    assert_eq!(state_w["state"]["seq"], 0);
    assert_eq!(state_w["state"]["whiteMs"], 180_000);
    assert_eq!(state_w["state"]["blackMs"], 180_000);

    ws_send(&mut ws_b, json!({ "type": "game:join", "gameId": game_id })).await;
    let state_b = ws_recv_until(&mut ws_b, |m| m["type"] == "game:state").await;
    assert_eq!(state_b["state"]["yourColor"], "black");
    assert_eq!(state_b["state"]["whiteConnected"], true);
    assert_eq!(state_b["state"]["blackConnected"], true);

    // 4. Illegal move rejection (e2e5 is illegal)
    ws_send(
        &mut ws_w,
        json!({ "type": "game:move", "gameId": game_id, "uci": "e2e5", "seq": 0 }),
    )
    .await;
    let rej_illegal = ws_recv_until(&mut ws_w, |m| m["type"] == "game:move_rejected").await;
    assert_eq!(rej_illegal["seq"], 0);
    let err_illegal = ws_recv_until(&mut ws_w, |m| m["type"] == "error").await;
    assert_eq!(err_illegal["code"], "ILLEGAL_MOVE");

    // 5. Wrong-turn rejection (Black tries to move on White's turn)
    ws_send(
        &mut ws_b,
        json!({ "type": "game:move", "gameId": game_id, "uci": "e7e5", "seq": 0 }),
    )
    .await;
    let err_turn = ws_recv_until(&mut ws_b, |m| m["type"] == "error").await;
    assert_eq!(err_turn["code"], "NOT_YOUR_TURN");

    // 6. Play Fool's Mate: 1. f3 e5 2. g4 Qh4#
    // Move 1 (ply 1, seq 0): White plays f2f3 (ply < 2 is free)
    ws_send(
        &mut ws_w,
        json!({ "type": "game:move", "gameId": game_id, "uci": "f2f3", "seq": 0 }),
    )
    .await;
    let m1_w = ws_recv_until(&mut ws_w, |m| m["type"] == "game:move_accepted").await;
    let m1_b = ws_recv_until(&mut ws_b, |m| m["type"] == "game:move_accepted").await;
    assert_eq!(m1_w["move"]["san"], "f3");
    assert_eq!(m1_w["turn"], "b");
    assert_eq!(m1_w["whiteMs"], 180_000);
    assert_eq!(m1_b["move"]["san"], "f3");

    // 7. Stale seq rejection (Black sends seq: 0 instead of 1)
    ws_send(
        &mut ws_b,
        json!({ "type": "game:move", "gameId": game_id, "uci": "e7e5", "seq": 0 }),
    )
    .await;
    let rej_stale = ws_recv_until(&mut ws_b, |m| m["type"] == "game:move_rejected").await;
    assert_eq!(rej_stale["seq"], 0);
    let err_stale = ws_recv_until(&mut ws_b, |m| m["type"] == "error").await;
    assert_eq!(err_stale["code"], "STALE_MOVE");

    // Move 2 (ply 2, seq 1): Black plays e7e5 (ply < 2 is free)
    ws_send(
        &mut ws_b,
        json!({ "type": "game:move", "gameId": game_id, "uci": "e7e5", "seq": 1 }),
    )
    .await;
    let m2_w = ws_recv_until(&mut ws_w, |m| m["type"] == "game:move_accepted").await;
    let m2_b = ws_recv_until(&mut ws_b, |m| m["type"] == "game:move_accepted").await;
    assert_eq!(m2_w["move"]["san"], "e5");
    assert_eq!(m2_b["turn"], "w");
    assert_eq!(m2_b["blackMs"], 180_000);

    // Wait > 150ms lag allowance so White's clock ticks down on move 3
    tokio::time::sleep(Duration::from_millis(250)).await;

    // Move 3 (ply 3, seq 2): White plays g2g4
    ws_send(
        &mut ws_w,
        json!({ "type": "game:move", "gameId": game_id, "uci": "g2g4", "seq": 2 }),
    )
    .await;
    let m3_w = ws_recv_until(&mut ws_w, |m| m["type"] == "game:move_accepted").await;
    let _m3_b = ws_recv_until(&mut ws_b, |m| m["type"] == "game:move_accepted").await;
    assert_eq!(m3_w["move"]["san"], "g4");
    assert_eq!(m3_w["turn"], "b");
    let white_ms_after_m3 = m3_w["whiteMs"].as_i64().unwrap();
    assert!(
        white_ms_after_m3 < 180_000,
        "expected whiteMs < 180000 after 250ms think, got {white_ms_after_m3}"
    );

    // Move 4 (ply 4, seq 3): Black plays d8h4 (Qh4# checkmate!)
    ws_send(
        &mut ws_b,
        json!({ "type": "game:move", "gameId": game_id, "uci": "d8h4", "seq": 3 }),
    )
    .await;
    let m4_w = ws_recv_until(&mut ws_w, |m| m["type"] == "game:move_accepted").await;
    assert_eq!(m4_w["move"]["san"], "Qh4#");
    assert_eq!(m4_w["inCheck"], true);

    let end_w = ws_recv_until(&mut ws_w, |m| m["type"] == "game:ended").await;
    let end_b = ws_recv_until(&mut ws_b, |m| m["type"] == "game:ended").await;
    assert_eq!(end_w["result"], "0-1");
    assert_eq!(end_w["termination"], "checkmate");
    assert_eq!(end_b["result"], "0-1");
    assert_eq!(end_b["termination"], "checkmate");
    assert!(end_w["whiteRatingAfter"].as_i64().unwrap() < 1200);
    assert!(end_w["blackRatingAfter"].as_i64().unwrap() > 1200);

    // 8. Verify SQLite persistence
    let row: (String, String, String, String, String, i64) = sqlx::query_as(
        "SELECT status, result, termination, pgn, moves_json, white_ms FROM games WHERE id = ?",
    )
    .bind(&game_id)
    .fetch_one(&state.pool)
    .await
    .expect("game row persisted in SQLite");

    assert_eq!(row.0, "completed");
    assert_eq!(row.1, "0-1");
    assert_eq!(row.2, "checkmate");
    assert!(row.3.contains("Qh4#"), "pgn should contain Qh4#: {}", row.3);
    let moves: Vec<Value> = serde_json::from_str(&row.4).unwrap();
    assert_eq!(moves.len(), 4);
    assert!(row.5 < 180_000);

    // Also verify GET /api/v1/games/:id returns the completed game
    let (status, game_detail) = get_json(&app, &format!("/api/v1/games/{game_id}"), None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(game_detail["status"], "completed");
    assert_eq!(game_detail["result"], "0-1");
    assert_eq!(game_detail["moves"].as_array().unwrap().len(), 4);
}

#[tokio::test]
async fn test_ws_disconnect_and_reconnect_restores_live_state() {
    let (addr, app, _state) = spawn_test_server().await;

    let (cookie_w, _) = create_guest(&app).await;
    let (cookie_b, _) = create_guest(&app).await;

    let (status, challenge) = post_json(
        &app,
        "/api/v1/challenges",
        &cookie_w,
        json!({
            "timeControl": "5+0",
            "rated": false,
            "colorPref": "white",
            "isPublic": true
        }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    let challenge_id = challenge["id"].as_str().unwrap();

    let (status, accept_res) = post_json(
        &app,
        &format!("/api/v1/challenges/{challenge_id}/accept"),
        &cookie_b,
        json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let game_id = accept_res["gameId"].as_str().unwrap().to_string();

    let mut ws_w = connect_ws(addr, Some(&cookie_w), Some("http://127.0.0.1:8080"))
        .await
        .unwrap();
    let mut ws_b = connect_ws(addr, Some(&cookie_b), Some("http://127.0.0.1:8080"))
        .await
        .unwrap();

    ws_send(&mut ws_w, json!({ "type": "game:join", "gameId": game_id })).await;
    let _ = ws_recv_until(&mut ws_w, |m| m["type"] == "game:state").await;

    ws_send(&mut ws_b, json!({ "type": "game:join", "gameId": game_id })).await;
    let _ = ws_recv_until(&mut ws_b, |m| m["type"] == "game:state").await;

    // Play 1. e4 e5
    ws_send(
        &mut ws_w,
        json!({ "type": "game:move", "gameId": game_id, "uci": "e2e4", "seq": 0 }),
    )
    .await;
    let _ = ws_recv_until(&mut ws_w, |m| m["type"] == "game:move_accepted").await;
    let _ = ws_recv_until(&mut ws_b, |m| m["type"] == "game:move_accepted").await;

    ws_send(
        &mut ws_b,
        json!({ "type": "game:move", "gameId": game_id, "uci": "e7e5", "seq": 1 }),
    )
    .await;
    let m2_w = ws_recv_until(&mut ws_w, |m| m["type"] == "game:move_accepted").await;
    let _ = ws_recv_until(&mut ws_b, |m| m["type"] == "game:move_accepted").await;
    let expected_fen = m2_w["fen"].as_str().unwrap().to_string();

    // Disconnect Black
    let _ = ws_b.close(None).await;
    drop(ws_b);

    // White receives opponent disconnected notification
    let opp_disc = ws_recv_until(&mut ws_w, |m| {
        m["type"] == "game:opponent_status" && m["connected"] == false
    })
    .await;
    assert_eq!(opp_disc["gameId"], game_id);
    assert!(opp_disc["graceSecondsRemaining"].as_u64().is_some());

    // Black reconnects and re-joins the game
    let mut ws_b2 = connect_ws(addr, Some(&cookie_b), Some("http://127.0.0.1:8080"))
        .await
        .unwrap();
    ws_send(&mut ws_b2, json!({ "type": "game:join", "gameId": game_id })).await;

    let restored = ws_recv_until(&mut ws_b2, |m| m["type"] == "game:state").await;
    let s = &restored["state"];
    assert_eq!(s["gameId"], game_id);
    assert_eq!(s["status"], "active");
    assert_eq!(s["seq"], 2);
    assert_eq!(s["yourColor"], "black");
    assert_eq!(s["fen"], expected_fen);
    assert_eq!(s["turn"], "w");
    assert_eq!(s["moves"].as_array().unwrap().len(), 2);
    assert_eq!(s["whiteConnected"], true);
    assert_eq!(s["blackConnected"], true);

    // White receives opponent reconnected notification
    let opp_reconn = ws_recv_until(&mut ws_w, |m| {
        m["type"] == "game:opponent_status" && m["connected"] == true
    })
    .await;
    assert_eq!(opp_reconn["gameId"], game_id);
}

#[tokio::test]
async fn test_ws_origin_and_auth_rejection() {
    let (addr, app, _state) = spawn_test_server().await;
    let (cookie, _) = create_guest(&app).await;

    // 1. Missing Origin header on /ws -> 403 Forbidden
    let err_missing = connect_ws(addr, Some(&cookie), None)
        .await
        .expect_err("missing Origin should be rejected");
    match err_missing {
        WsError::Http(resp) => assert_eq!(resp.status(), StatusCode::FORBIDDEN),
        other => panic!("expected Http(403), got {other:?}"),
    }

    // 2. Bad Origin header on /ws -> 403 Forbidden
    let err_bad = connect_ws(addr, Some(&cookie), Some("https://evil.example.com"))
        .await
        .expect_err("mismatched Origin should be rejected");
    match err_bad {
        WsError::Http(resp) => assert_eq!(resp.status(), StatusCode::FORBIDDEN),
        other => panic!("expected Http(403), got {other:?}"),
    }

    // 3. Valid Origin but missing cp_session cookie -> 401 Unauthorized
    let err_unauth = connect_ws(addr, None, Some("http://127.0.0.1:8080"))
        .await
        .expect_err("unauthenticated /ws should be rejected");
    match err_unauth {
        WsError::Http(resp) => assert_eq!(resp.status(), StatusCode::UNAUTHORIZED),
        other => panic!("expected Http(401), got {other:?}"),
    }
}
