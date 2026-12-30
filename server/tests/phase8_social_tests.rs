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

async fn spawn_server() -> (SocketAddr, Router, AppState) {
    let pool = init_pool("sqlite::memory:")
        .await
        .expect("init_pool should succeed");
    let state = AppState::new(Config::for_test(), pool);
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
    if bytes.is_empty() {
        return Value::Null;
    }
    serde_json::from_slice(&bytes).unwrap_or(Value::Null)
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
    let cookie = extract_session_cookie(&res).unwrap();
    let profile = read_json(res).await;
    (cookie, profile)
}

async fn request_json(
    app: &Router,
    method: &str,
    uri: &str,
    cookie: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::ORIGIN, "http://127.0.0.1:8080")
        .header(header::COOKIE, cookie);

    let req_body = if let Some(b) = body {
        builder = builder.header(header::CONTENT_TYPE, "application/json");
        Body::from(b.to_string())
    } else {
        Body::empty()
    };

    let mut req = builder.body(req_body).unwrap();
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
async fn test_friends_api_lifecycle() {
    let (_addr, app, state) = spawn_server().await;
    let (cookie_a, user_a) = create_guest(&app).await;
    let (cookie_b, user_b) = create_guest(&app).await;
    let name_a = user_a["username"].as_str().unwrap();
    let name_b = user_b["username"].as_str().unwrap();

    // 1. Initially empty
    let (st, list_a) = request_json(&app, "GET", "/api/v1/friends", &cookie_a, None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(list_a["friends"].as_array().unwrap().len(), 0);
    assert_eq!(list_a["incoming"].as_array().unwrap().len(), 0);
    assert_eq!(list_a["outgoing"].as_array().unwrap().len(), 0);

    // 2. Self-request rejected
    let (st, _) = request_json(
        &app,
        "POST",
        "/api/v1/friends/request",
        &cookie_a,
        Some(json!({ "username": name_a })),
    )
    .await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    // 3. Unknown user rejected
    let (st, _) = request_json(
        &app,
        "POST",
        "/api/v1/friends/request",
        &cookie_a,
        Some(json!({ "username": "NoSuchUser_99999" })),
    )
    .await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // 4. A sends request to B -> 201 Created
    let (st, req_ab) = request_json(
        &app,
        "POST",
        "/api/v1/friends/request",
        &cookie_a,
        Some(json!({ "username": name_b })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let req_id_1 = req_ab["id"].as_str().unwrap().to_string();

    // 5. Duplicate request rejected
    let (st, _) = request_json(
        &app,
        "POST",
        "/api/v1/friends/request",
        &cookie_a,
        Some(json!({ "username": name_b })),
    )
    .await;
    assert!(!st.is_success());

    // 6. Requester A cannot accept their own request
    let (st, _) = request_json(
        &app,
        "POST",
        &format!("/api/v1/friends/{req_id_1}/accept"),
        &cookie_a,
        None,
    )
    .await;
    assert!(!st.is_success());

    // 7. B sees incoming, declines it
    let (st, list_b) = request_json(&app, "GET", "/api/v1/friends", &cookie_b, None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(list_b["incoming"].as_array().unwrap().len(), 1);

    let (st, _) = request_json(
        &app,
        "POST",
        &format!("/api/v1/friends/{req_id_1}/decline"),
        &cookie_b,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    // 8. Immediate re-request after decline hits 24-hour cooldown (429)
    let (st, _) = request_json(
        &app,
        "POST",
        "/api/v1/friends/request",
        &cookie_a,
        Some(json!({ "username": name_b })),
    )
    .await;
    assert_eq!(st, StatusCode::TOO_MANY_REQUESTS);

    // After cooldown expires, A can send a new request and B accepts it
    let old_ts = (chrono::Utc::now() - chrono::Duration::hours(25)).to_rfc3339();
    sqlx::query("UPDATE friendships SET updated_at = ? WHERE id = ?")
        .bind(&old_ts)
        .bind(&req_id_1)
        .execute(&state.pool)
        .await
        .unwrap();

    let (st, req_ab2) = request_json(
        &app,
        "POST",
        "/api/v1/friends/request",
        &cookie_a,
        Some(json!({ "username": name_b })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let req_id_2 = req_ab2["id"].as_str().unwrap().to_string();

    let (st, _) = request_json(
        &app,
        "POST",
        &format!("/api/v1/friends/{req_id_2}/accept"),
        &cookie_b,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    // 9. Both see each other in friends
    let (_, list_a2) = request_json(&app, "GET", "/api/v1/friends", &cookie_a, None).await;
    let (_, list_b2) = request_json(&app, "GET", "/api/v1/friends", &cookie_b, None).await;
    assert_eq!(list_a2["friends"].as_array().unwrap().len(), 1);
    assert_eq!(list_a2["friends"][0]["username"], name_b);
    assert_eq!(list_b2["friends"].as_array().unwrap().len(), 1);
    assert_eq!(list_b2["friends"][0]["username"], name_a);

    // 9b. Accepted friend can see A's unshared bot games; stranger cannot
    let (cookie_c, _) = create_guest(&app).await;
    let (st, bot_created) = request_json(
        &app,
        "POST",
        "/api/v1/games/bot",
        &cookie_a,
        Some(json!({
            "playerColor": "white",
            "botLevel": 3,
            "timeControl": "5+0",
            "result": "1-0",
            "termination": "resignation",
            "moves": ["e2e4", "e7e5"]
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let bot_gid = bot_created["gameId"].as_str().unwrap();

    // Friend B sees A's bot game on profile and real username on game detail
    let (st, prof_b) = request_json(&app, "GET", &format!("/api/v1/users/{name_a}"), &cookie_b, None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(prof_b["recentGames"].as_array().unwrap().iter().any(|g| g["gameId"] == bot_gid));
    let (st, detail_b) = request_json(&app, "GET", &format!("/api/v1/games/{bot_gid}"), &cookie_b, None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(detail_b["white"]["username"], name_a);

    // Stranger C cannot see A's bot game on profile and sees Anonymous on detail
    let (st, prof_c) = request_json(&app, "GET", &format!("/api/v1/users/{name_a}"), &cookie_c, None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(prof_c["recentGames"].as_array().unwrap().is_empty());
    let (st, detail_c) = request_json(&app, "GET", &format!("/api/v1/games/{bot_gid}"), &cookie_c, None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(detail_c["white"]["username"], "Anonymous");

    // 10. Remove friend via DELETE -> 204 No Content
    let friendship_id = list_a2["friends"][0]["id"].as_str().unwrap();
    let (st, _) = request_json(
        &app,
        "DELETE",
        &format!("/api/v1/friends/{friendship_id}"),
        &cookie_a,
        None,
    )
    .await;
    assert_eq!(st, StatusCode::NO_CONTENT);

    // Former friend B can no longer see A's unshared bot game
    let (st, prof_b_after) = request_json(&app, "GET", &format!("/api/v1/users/{name_a}"), &cookie_b, None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(prof_b_after["recentGames"].as_array().unwrap().is_empty());

    let (_, list_a3) = request_json(&app, "GET", "/api/v1/friends", &cookie_a, None).await;
    assert_eq!(list_a3["friends"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn test_ws_game_chat_and_reconnect_history() {
    let (addr, app, _state) = spawn_server().await;
    let (cookie_w, user_w) = create_guest(&app).await;
    let (cookie_b, _user_b) = create_guest(&app).await;
    let white_name = user_w["username"].as_str().unwrap().to_string();

    // Create & accept challenge
    let (st, ch) = request_json(
        &app,
        "POST",
        "/api/v1/challenges",
        &cookie_w,
        Some(json!({
            "timeControl": "5+0",
            "rated": false,
            "colorPref": "white",
            "isPublic": true
        })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let ch_id = ch["id"].as_str().unwrap();

    let (st, acc) = request_json(
        &app,
        "POST",
        &format!("/api/v1/challenges/{ch_id}/accept"),
        &cookie_b,
        Some(json!({})),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let game_id = acc["gameId"].as_str().unwrap().to_string();

    let mut ws_w = connect_ws(addr, &cookie_w).await;
    let mut ws_b = connect_ws(addr, &cookie_b).await;

    ws_send(&mut ws_w, json!({ "type": "game:join", "gameId": game_id })).await;
    let _ = ws_recv_until(&mut ws_w, |m| m["type"] == "game:state").await;

    ws_send(&mut ws_b, json!({ "type": "game:join", "gameId": game_id })).await;
    let _ = ws_recv_until(&mut ws_b, |m| m["type"] == "game:state").await;

    // 1. White sends chat -> both receive game:chat_message
    ws_send(
        &mut ws_w,
        json!({ "type": "game:chat", "gameId": game_id, "text": "Good luck!" }),
    )
    .await;
    let chat_w = ws_recv_until(&mut ws_w, |m| m["type"] == "game:chat_message").await;
    let chat_b = ws_recv_until(&mut ws_b, |m| m["type"] == "game:chat_message").await;
    assert_eq!(chat_w["gameId"], game_id);
    assert_eq!(chat_w["message"]["text"], "Good luck!");
    assert_eq!(chat_w["message"]["senderUsername"], white_name);
    assert_eq!(chat_b["message"]["text"], "Good luck!");

    // 2. >280 char chat rejected with INVALID_PAYLOAD
    let too_long = "x".repeat(281);
    ws_send(
        &mut ws_b,
        json!({ "type": "game:chat", "gameId": game_id, "text": too_long }),
    )
    .await;
    let err_long = ws_recv_until(&mut ws_b, |m| m["type"] == "error").await;
    assert_eq!(err_long["code"], "INVALID_PAYLOAD");

    // 3. Empty/whitespace chat rejected with INVALID_PAYLOAD
    ws_send(
        &mut ws_b,
        json!({ "type": "game:chat", "gameId": game_id, "text": "   " }),
    )
    .await;
    let err_empty = ws_recv_until(&mut ws_b, |m| m["type"] == "error").await;
    assert_eq!(err_empty["code"], "INVALID_PAYLOAD");

    // 4. Black disconnects and reconnects -> state.chat restores history
    let _ = ws_b.close(None).await;
    drop(ws_b);

    let mut ws_b2 = connect_ws(addr, &cookie_b).await;
    ws_send(&mut ws_b2, json!({ "type": "game:join", "gameId": game_id })).await;
    let restored = ws_recv_until(&mut ws_b2, |m| m["type"] == "game:state").await;
    let chat_history = restored["state"]["chat"]
        .as_array()
        .expect("chat history present on reconnect");
    assert_eq!(chat_history.len(), 1);
    assert_eq!(chat_history[0]["text"], "Good luck!");
    assert_eq!(chat_history[0]["senderUsername"], white_name);
}
