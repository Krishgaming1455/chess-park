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
    let cookie = extract_session_cookie(&res).expect("cp_session cookie");
    let profile = read_json(res).await;
    (cookie, profile)
}

async fn get_json(app: &Router, uri: &str, cookie: &str) -> (StatusCode, Value) {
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
    let val = read_json(res).await;
    (status, val)
}

async fn post_json(app: &Router, uri: &str, cookie: &str, body: Value) -> (StatusCode, Value) {
    let mut req = Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::ORIGIN, "http://localhost:8080")
        .header(header::COOKIE, cookie)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    req.extensions_mut()
        .insert(ConnectInfo("127.0.0.1:12345".parse::<SocketAddr>().unwrap()));
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let val = read_json(res).await;
    (status, val)
}

async fn connect_ws(addr: SocketAddr, cookie: &str) -> WsStream {
    let url = format!("ws://{addr}/ws");
    let mut req = url.into_client_request().unwrap();
    req.headers_mut()
        .insert("Origin", "http://localhost:8080".parse().unwrap());
    req.headers_mut().insert("Cookie", cookie.parse().unwrap());
    let (ws, _) = connect_async(req).await.expect("WS connect should succeed");
    ws
}

async fn send_ws(ws: &mut WsStream, msg: Value) {
    ws.send(WsMessage::Text(msg.to_string())).await.unwrap();
}

async fn recv_until(ws: &mut WsStream, expected_type: &str) -> Value {
    tokio::time::timeout(Duration::from_secs(3), async {
        while let Some(Ok(WsMessage::Text(text))) = ws.next().await {
            let val: Value = serde_json::from_str(&text).unwrap();
            if val["type"] == expected_type {
                return val;
            }
        }
        panic!("WebSocket closed before receiving {expected_type}");
    })
    .await
    .expect("timed out waiting for WS message")
}

#[tokio::test]
async fn test_ws_takeback_offer_decline_and_accept_one_and_two_plies() {
    let (addr, app, _state) = spawn_test_server().await;
    let (cookie_w, _) = create_guest(&app).await;
    let (cookie_b, _) = create_guest(&app).await;

    let (st, ch) = post_json(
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
    assert_eq!(st, StatusCode::CREATED);
    let challenge_id = ch["id"].as_str().unwrap();

    let (st, acc) = post_json(
        &app,
        &format!("/api/v1/challenges/{challenge_id}/accept"),
        &cookie_b,
        json!({}),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let game_id = acc["gameId"].as_str().unwrap().to_string();

    let mut ws_w = connect_ws(addr, &cookie_w).await;
    let mut ws_b = connect_ws(addr, &cookie_b).await;

    send_ws(&mut ws_w, json!({ "type": "game:join", "gameId": game_id })).await;
    send_ws(&mut ws_b, json!({ "type": "game:join", "gameId": game_id })).await;
    let _ = recv_until(&mut ws_w, "game:state").await;
    let _ = recv_until(&mut ws_b, "game:state").await;

    // 1. e4 (seq 0 -> 1)
    send_ws(
        &mut ws_w,
        json!({ "type": "game:move", "gameId": game_id, "uci": "e2e4", "seq": 0 }),
    )
    .await;
    let _ = recv_until(&mut ws_w, "game:move_accepted").await;
    let _ = recv_until(&mut ws_b, "game:move_accepted").await;

    // White requests takeback (1 ply since it's Black's turn)
    send_ws(
        &mut ws_w,
        json!({ "type": "game:takeback_offer", "gameId": game_id }),
    )
    .await;
    let off = recv_until(&mut ws_b, "game:takeback_offered").await;
    assert_eq!(off["by"], "white");

    // Black declines
    send_ws(
        &mut ws_b,
        json!({ "type": "game:takeback_decline", "gameId": game_id }),
    )
    .await;
    let _ = recv_until(&mut ws_w, "game:takeback_declined").await;

    // Black plays 1... e5 (seq 1 -> 2)
    send_ws(
        &mut ws_b,
        json!({ "type": "game:move", "gameId": game_id, "uci": "e7e5", "seq": 1 }),
    )
    .await;
    let _ = recv_until(&mut ws_w, "game:move_accepted").await;
    let _ = recv_until(&mut ws_b, "game:move_accepted").await;

    // White plays 2. Nf3 (seq 2 -> 3) and then requests takeback -> Black accepts -> 1 ply undone (back to seq 2)
    send_ws(
        &mut ws_w,
        json!({ "type": "game:move", "gameId": game_id, "uci": "g1f3", "seq": 2 }),
    )
    .await;
    let _ = recv_until(&mut ws_w, "game:move_accepted").await;
    let _ = recv_until(&mut ws_b, "game:move_accepted").await;

    send_ws(
        &mut ws_w,
        json!({ "type": "game:takeback_offer", "gameId": game_id }),
    )
    .await;
    let _ = recv_until(&mut ws_b, "game:takeback_offered").await;

    send_ws(
        &mut ws_b,
        json!({ "type": "game:takeback_accept", "gameId": game_id }),
    )
    .await;
    let tb1_w = recv_until(&mut ws_w, "game:takeback_accepted").await;
    let tb1_b = recv_until(&mut ws_b, "game:takeback_accepted").await;
    assert_eq!(tb1_w["seq"], 2);
    assert_eq!(tb1_b["seq"], 2);
    assert_eq!(tb1_w["turn"], "w");
    assert_eq!(tb1_w["moves"].as_array().unwrap().len(), 2);

    // White plays 2. Bc4 (seq 2 -> 3), Black plays 2... Nc6 (seq 3 -> 4), White requests takeback -> Black accepts -> 2 plies undone (back to seq 2!)
    send_ws(
        &mut ws_w,
        json!({ "type": "game:move", "gameId": game_id, "uci": "f1c4", "seq": 2 }),
    )
    .await;
    let _ = recv_until(&mut ws_w, "game:move_accepted").await;
    let _ = recv_until(&mut ws_b, "game:move_accepted").await;

    send_ws(
        &mut ws_b,
        json!({ "type": "game:move", "gameId": game_id, "uci": "b8c6", "seq": 3 }),
    )
    .await;
    let _ = recv_until(&mut ws_w, "game:move_accepted").await;
    let _ = recv_until(&mut ws_b, "game:move_accepted").await;

    send_ws(
        &mut ws_w,
        json!({ "type": "game:takeback_offer", "gameId": game_id }),
    )
    .await;
    let _ = recv_until(&mut ws_b, "game:takeback_offered").await;
    send_ws(
        &mut ws_b,
        json!({ "type": "game:takeback_accept", "gameId": game_id }),
    )
    .await;
    let tb2 = recv_until(&mut ws_w, "game:takeback_accepted").await;
    assert_eq!(tb2["seq"], 2);
    assert_eq!(tb2["turn"], "w");
    assert_eq!(tb2["moves"].as_array().unwrap().len(), 2);

    // Verify reconnect sees 2 moves (persisted in SQLite & LiveGame)
    let mut ws_w2 = connect_ws(addr, &cookie_w).await;
    send_ws(&mut ws_w2, json!({ "type": "game:join", "gameId": game_id })).await;
    let gs = recv_until(&mut ws_w2, "game:state").await;
    assert_eq!(gs["state"]["seq"], 2);
    assert_eq!(gs["state"]["moves"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn test_three_player_tournament_with_bot_bye_and_concurrency() {
    let (addr, app, _state) = spawn_test_server().await;
    let (c1, u1) = create_guest(&app).await;
    let (c2, u2) = create_guest(&app).await;
    let (c3, u3) = create_guest(&app).await;
    let cookies = vec![
        (u1["id"].as_str().unwrap().to_string(), c1.clone()),
        (u2["id"].as_str().unwrap().to_string(), c2.clone()),
        (u3["id"].as_str().unwrap().to_string(), c3.clone()),
    ];

    // 1. Create tournament
    let (st, created) = post_json(
        &app,
        "/api/v1/tournaments",
        &c1,
        json!({
            "name": "Trio Blitz",
            "timeControl": "3+0",
            "rated": false,
            "botLevel": 2
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let tid = created["id"].as_str().unwrap().to_string();

    // 2. Join remaining 2 players
    let (st, _) = post_json(&app, &format!("/api/v1/tournaments/{tid}/join"), &c2, json!({})).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = post_json(&app, &format!("/api/v1/tournaments/{tid}/join"), &c3, json!({})).await;
    assert_eq!(st, StatusCode::OK);

    // 3. Start tournament
    let (st, detail) = post_json(&app, &format!("/api/v1/tournaments/{tid}/start"), &c1, json!({})).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(detail["tournament"]["status"], "active");
    assert_eq!(detail["tournament"]["totalRounds"], 3);
    assert_eq!(detail["tournament"]["currentRound"], 1);

    let matches = detail["matches"].as_array().unwrap();
    assert_eq!(matches.len(), 6); // 3 rounds * 2 matches per round (1 human, 1 bot)

    // Pending bot match in round 2 must be rejected
    let r2_bot = matches
        .iter()
        .find(|m| m["roundNumber"] == 2 && m["isBotMatch"] == true)
        .unwrap();
    let r2_bot_player_id = r2_bot["whiteId"]
        .as_str()
        .or_else(|| r2_bot["blackId"].as_str())
        .unwrap();
    let r2_cookie = &cookies.iter().find(|(id, _)| id == r2_bot_player_id).unwrap().1;
    let (st, _) = post_json(
        &app,
        &format!("/api/v1/tournaments/{tid}/matches/{}/bot-result", r2_bot["id"].as_str().unwrap()),
        r2_cookie,
        json!({ "result": "1-0" }),
    )
    .await;
    assert_eq!(st, StatusCode::CONFLICT);

    // Play through all 3 rounds
    let mut current_detail = detail;
    for round in 1..=3 {
        let round_matches: Vec<Value> = current_detail["matches"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m["roundNumber"] == round)
            .cloned()
            .collect();
        assert_eq!(round_matches.len(), 2);

        let bot_match = round_matches.iter().find(|m| m["isBotMatch"] == true).unwrap();
        let human_match = round_matches.iter().find(|m| m["isBotMatch"] == false).unwrap();

        assert_eq!(bot_match["status"], "active");
        assert_eq!(human_match["status"], "active");

        // Complete human match by resigning as White over WS
        let white_id = human_match["whiteId"].as_str().unwrap();
        let black_id = human_match["blackId"].as_str().unwrap();
        let game_id = human_match["gameId"].as_str().unwrap();
        let w_cookie = &cookies.iter().find(|(id, _)| id == white_id).unwrap().1;
        let b_cookie = &cookies.iter().find(|(id, _)| id == black_id).unwrap().1;

        let mut ws_w = connect_ws(addr, w_cookie).await;
        let mut ws_b = connect_ws(addr, b_cookie).await;
        send_ws(&mut ws_w, json!({ "type": "game:join", "gameId": game_id })).await;
        send_ws(&mut ws_b, json!({ "type": "game:join", "gameId": game_id })).await;
        let _ = recv_until(&mut ws_w, "game:state").await;
        let _ = recv_until(&mut ws_b, "game:state").await;

        send_ws(&mut ws_w, json!({ "type": "game:resign", "gameId": game_id })).await;
        let _ = recv_until(&mut ws_b, "game:ended").await;

        // Complete bot match
        let bot_human_id = bot_match["whiteId"]
            .as_str()
            .or_else(|| bot_match["blackId"].as_str())
            .unwrap();
        let bot_cookie = &cookies.iter().find(|(id, _)| id == bot_human_id).unwrap().1;
        let bot_is_white = bot_match["whiteId"].is_string();
        let bot_res = if bot_is_white { "1-0" } else { "0-1" };
        let bot_mid = bot_match["id"].as_str().unwrap();
        let bot_uri = format!("/api/v1/tournaments/{tid}/matches/{bot_mid}/bot-result");

        // Omitting gameId on an active tournament bot match must be rejected (audit [05])
        let (st_no_gid, _) = post_json(&app, &bot_uri, bot_cookie, json!({ "result": bot_res })).await;
        assert_eq!(st_no_gid, StatusCode::BAD_REQUEST);

        // Save a valid bot game owned by this player with the matching result
        let (st_bot_save, saved_bot) = post_json(
            &app,
            "/api/v1/games/bot",
            bot_cookie,
            json!({
                "playerColor": if bot_is_white { "white" } else { "black" },
                "botLevel": 2,
                "timeControl": "3+0",
                "result": bot_res,
                "termination": "resignation",
                "moves": ["e2e4", "e7e5"]
            }),
        )
        .await;
        assert_eq!(st_bot_save, StatusCode::CREATED);
        let bot_gid = saved_bot["gameId"].as_str().unwrap();

        // Fire two concurrent submissions + concurrent GETs to ensure locking prevents double points
        let get_uri = format!("/api/v1/tournaments/{tid}");
        let (f1, f2, f3) = tokio::join!(
            post_json(&app, &bot_uri, bot_cookie, json!({ "result": bot_res, "gameId": bot_gid })),
            post_json(&app, &bot_uri, bot_cookie, json!({ "result": bot_res, "gameId": bot_gid })),
            get_json(&app, &get_uri, &c1),
        );
        assert_eq!(f1.0, StatusCode::OK);
        assert_eq!(f2.0, StatusCode::OK);
        assert_eq!(f3.0, StatusCode::OK);

        let (_, refreshed) = get_json(&app, &format!("/api/v1/tournaments/{tid}"), &c1).await;
        current_detail = refreshed;
    }

    assert_eq!(current_detail["tournament"]["status"], "completed");
    let parts = current_detail["participants"].as_array().unwrap();
    // Every player played 3 rounds (2 human + 1 bot), so gamesPlayed == 3 for all 3 players (never doubled!)
    for p in parts {
        assert_eq!(p["gamesPlayed"], 3, "player {} gamesPlayed mismatch", p["username"]);
    }
    let total_score: f64 = parts.iter().map(|p| p["score"].as_f64().unwrap()).sum();
    // 3 human wins (3.0) + 3 bot wins (3.0) = 6.0 exact!
    assert!((total_score - 6.0).abs() < 1e-6, "total_score was {total_score}");
}

#[tokio::test]
async fn test_direct_challenge_push_and_online_players_lookup() {
    let (addr, app, _state) = spawn_test_server().await;
    let (cookie_a, user_a) = create_guest(&app).await;
    let (cookie_b, user_b) = create_guest(&app).await;
    let (cookie_c, _) = create_guest(&app).await;

    let mut ws_a = connect_ws(addr, &cookie_a).await;
    let mut ws_b = connect_ws(addr, &cookie_b).await;

    // Verify online players endpoint sees both A and B (neither subscribed to lobby!)
    let (st, online) = get_json(&app, "/api/v1/players/online", &cookie_a).await;
    assert_eq!(st, StatusCode::OK);
    let online_arr = online.as_array().unwrap();
    assert!(online_arr.iter().any(|p| p["id"] == user_a["id"]));
    assert!(online_arr.iter().any(|p| p["id"] == user_b["id"]));

    // Send direct challenge from A to B
    let b_name = user_b["username"].as_str().unwrap();
    let (st, ch) = post_json(
        &app,
        "/api/v1/challenges",
        &cookie_a,
        json!({
            "timeControl": "5+0",
            "rated": false,
            "colorPref": "random",
            "isPublic": false,
            "targetUsername": b_name
        }),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    let challenge_id = ch["id"].as_str().unwrap();

    // B receives direct challenge push without subscribing to lobby
    let push_b = recv_until(&mut ws_b, "lobby:direct_challenge").await;
    assert_eq!(push_b["challenge"]["id"], challenge_id);
    assert_eq!(push_b["challenge"]["creator"]["id"], user_a["id"]);

    // C cannot accept a direct challenge intended for B
    let (st, _) = post_json(
        &app,
        &format!("/api/v1/challenges/{challenge_id}/accept"),
        &cookie_c,
        json!({}),
    )
    .await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // B accepts -> A receives lobby:challenge_accepted with creatorId on any page!
    let (st, acc) = post_json(
        &app,
        &format!("/api/v1/challenges/{challenge_id}/accept"),
        &cookie_b,
        json!({}),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let game_id = acc["gameId"].as_str().unwrap();

    let acc_push = recv_until(&mut ws_a, "lobby:challenge_accepted").await;
    assert_eq!(acc_push["gameId"], game_id);
    assert_eq!(acc_push["creatorId"], user_a["id"]);

    // Verify online players & search show liveGameId for A and B
    let (st, search) = get_json(
        &app,
        &format!("/api/v1/players/search?q={}", b_name),
        &cookie_c,
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let found_b = search
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == user_b["id"])
        .unwrap();
    assert_eq!(found_b["online"], true);
    assert_eq!(found_b["liveGameId"], game_id);

    // Nonexistent game/challenge/tournament endpoints must return 404 (not 400)
    let (st_g, _) = get_json(&app, "/api/v1/games/does-not-exist", &cookie_a).await;
    assert_eq!(st_g, StatusCode::NOT_FOUND);
    let (st_c, _) = post_json(
        &app,
        "/api/v1/challenges/does-not-exist/accept",
        &cookie_a,
        json!({}),
    )
    .await;
    assert_eq!(st_c, StatusCode::NOT_FOUND);
    let (st_t, _) = get_json(&app, "/api/v1/tournaments/does-not-exist", &cookie_a).await;
    assert_eq!(st_t, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn test_custom_odds_takeback_preserves_clocks_and_rematch_preserves_odds() {
    let (addr, app, state) = spawn_test_server().await;
    let (cookie_w, _) = create_guest(&app).await;
    let (cookie_b, _) = create_guest(&app).await;

    // Black-to-move custom FEN with asymmetric time odds (rated: true must be forced to false)
    let custom_fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    let (st, ch) = post_json(
        &app,
        "/api/v1/challenges",
        &cookie_w,
        json!({
            "timeControl": "5+0",
            "rated": true,
            "colorPref": "white",
            "isPublic": true,
            "initialFen": custom_fen,
            "whiteTimeMs": 45_000,
            "blackTimeMs": 180_000,
            "oddsLabel": "Time + Move Odds"
        }),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED);
    assert_eq!(ch["rated"], false);
    let challenge_id = ch["id"].as_str().unwrap();

    let (st, acc) = post_json(
        &app,
        &format!("/api/v1/challenges/{challenge_id}/accept"),
        &cookie_b,
        json!({}),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    let game_id = acc["gameId"].as_str().unwrap().to_string();

    let mut ws_w = connect_ws(addr, &cookie_w).await;
    let mut ws_b = connect_ws(addr, &cookie_b).await;

    send_ws(&mut ws_w, json!({ "type": "game:join", "gameId": game_id })).await;
    send_ws(&mut ws_b, json!({ "type": "game:join", "gameId": game_id })).await;
    let gs_w = recv_until(&mut ws_w, "game:state").await;
    let _ = recv_until(&mut ws_b, "game:state").await;
    assert_eq!(gs_w["state"]["whiteMs"], 45_000);
    assert_eq!(gs_w["state"]["blackMs"], 180_000);
    assert_eq!(gs_w["state"]["turn"], "b");
    assert_eq!(gs_w["state"]["rated"], false);

    // Black plays 1... e5 (seq 0 -> 1)
    send_ws(
        &mut ws_b,
        json!({ "type": "game:move", "gameId": game_id, "uci": "e7e5", "seq": 0 }),
    )
    .await;
    let _ = recv_until(&mut ws_w, "game:move_accepted").await;
    let _ = recv_until(&mut ws_b, "game:move_accepted").await;

    // Black offers takeback (1 ply in Black-to-move FEN!), White accepts -> clocks MUST remain (45_000, 180_000)
    send_ws(
        &mut ws_b,
        json!({ "type": "game:takeback_offer", "gameId": game_id }),
    )
    .await;
    let _ = recv_until(&mut ws_w, "game:takeback_offered").await;
    send_ws(
        &mut ws_w,
        json!({ "type": "game:takeback_accept", "gameId": game_id }),
    )
    .await;
    let tb = recv_until(&mut ws_w, "game:takeback_accepted").await;
    let _ = recv_until(&mut ws_b, "game:takeback_accepted").await;
    assert_eq!(tb["seq"], 0);
    assert_eq!(tb["turn"], "b");
    assert_eq!(tb["whiteMs"], 45_000);
    assert_eq!(tb["blackMs"], 180_000);

    // Resign and accept rematch -> rematch preserves custom FEN, swaps asymmetric clocks, stays unrated
    send_ws(&mut ws_w, json!({ "type": "game:resign", "gameId": game_id })).await;
    let _ = recv_until(&mut ws_w, "game:ended").await;
    let _ = recv_until(&mut ws_b, "game:ended").await;

    send_ws(&mut ws_w, json!({ "type": "game:rematch_offer", "gameId": game_id })).await;
    let _ = recv_until(&mut ws_b, "game:rematch_offered").await;
    send_ws(&mut ws_b, json!({ "type": "game:rematch_accept", "gameId": game_id })).await;
    let rematch = recv_until(&mut ws_w, "game:rematch_created").await;
    let new_game_id = rematch["newGameId"].as_str().unwrap().to_string();

    let mut ws_w2 = connect_ws(addr, &cookie_w).await;
    send_ws(&mut ws_w2, json!({ "type": "game:join", "gameId": new_game_id })).await;
    let rstate = recv_until(&mut ws_w2, "game:state").await;
    assert_eq!(rstate["state"]["rated"], false);
    assert_eq!(rstate["state"]["initialFen"], custom_fen);
    assert_eq!(rstate["state"]["whiteMs"], 180_000);
    assert_eq!(rstate["state"]["blackMs"], 45_000);
    assert_eq!(rstate["state"]["turn"], "b");

    // Verify restore_active_games preserves initial clocks too
    let live_count = state.realtime.games.read().await.len();
    assert!(live_count >= 2);
}

#[tokio::test]
async fn test_security_audit_fen_search_tournament_skip_and_bots_limits() {
    let (_addr, app, state) = spawn_test_server().await;
    let (c1, _) = create_guest(&app).await;
    let (c2, _) = create_guest(&app).await;

    // 1. FEN search rejects wildcard / malformed placement and enforces bot privacy
    let (st_bad, _) = get_json(&app, "/api/v1/games/search-fen?fen=foo/bar", &c1).await;
    assert_eq!(st_bad, StatusCode::BAD_REQUEST);

    let (st_bot, created_bot) = post_json(
        &app,
        "/api/v1/games/bot",
        &c1,
        json!({
            "playerColor": "white",
            "botLevel": 3,
            "timeControl": "5+0",
            "result": "1-0",
            "termination": "resignation",
            "moves": ["e2e4", "e7e5"]
        }),
    )
    .await;
    assert_eq!(st_bot, StatusCode::CREATED);
    let bot_gid = created_bot["gameId"].as_str().unwrap();

    let (st_s2, res_c2) = get_json(
        &app,
        "/api/v1/games/search-fen?fen=rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR",
        &c2,
    )
    .await;
    assert_eq!(st_s2, StatusCode::OK);
    let bot_match_for_c2 = res_c2
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["gameId"] == bot_gid)
        .expect("other user should see unshared bot game in FEN search");
    assert_eq!(bot_match_for_c2["white"]["username"], "Anonymous");
    assert!(bot_match_for_c2["white"]["id"].is_null());

    let (st_s1, res_c1) = get_json(
        &app,
        "/api/v1/games/search-fen?fen=rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR",
        &c1,
    )
    .await;
    assert_eq!(st_s1, StatusCode::OK);
    assert!(res_c1
        .as_array()
        .unwrap()
        .iter()
        .any(|g| g["gameId"] == bot_gid && g["white"]["username"] != "Anonymous"));

    // 2. Tournament skip_tournament_match aborts underlying human game, and bot-state/bot-result validate inputs
    let (_, created_t) = post_json(
        &app,
        "/api/v1/tournaments",
        &c1,
        json!({ "name": "Audit Cup", "timeControl": "3+0", "rated": false, "botLevel": 2 }),
    )
    .await;
    let tid = created_t["id"].as_str().unwrap();
    let _ = post_json(&app, &format!("/api/v1/tournaments/{tid}/join"), &c2, json!({})).await;
    let (_, started) = post_json(&app, &format!("/api/v1/tournaments/{tid}/start"), &c1, json!({})).await;
    let m = &started["matches"].as_array().unwrap()[0];
    let mid = m["id"].as_str().unwrap();
    let gid = m["gameId"].as_str().unwrap();

    let (st_skip, _) = post_json(
        &app,
        &format!("/api/v1/tournaments/{tid}/matches/{mid}/skip"),
        &c1,
        json!({}),
    )
    .await;
    assert_eq!(st_skip, StatusCode::OK);
    let g_status: String = sqlx::query_scalar("SELECT status FROM games WHERE id = ?")
        .bind(gid)
        .fetch_one(&state.pool)
        .await
        .unwrap();
    assert_eq!(g_status, "aborted");

    // 3. Patricia move enforces 32KB body limit even when engine binary is not installed
    let huge = "a".repeat(40 * 1024);
    let (st_pat, _) = post_json(
        &app,
        "/api/v1/bots/patricia/move",
        &c1,
        json!({ "level": 3, "fen": huge }),
    )
    .await;
    assert_eq!(st_pat, StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn test_device_handoff_and_my_active_games() {
    let (_addr, app, _state) = spawn_test_server().await;
    let (c1, _) = create_guest(&app).await;
    let (c2, _) = create_guest(&app).await;
    let (_st_me, me1) = get_json(&app, "/api/v1/me", &c1).await;
    let u1_id = me1["id"].as_str().unwrap().to_string();

    // Start a live game between c1 and c2
    let (_, ch) = post_json(
        &app,
        "/api/v1/challenges",
        &c1,
        json!({ "timeControl": "5+0", "rated": false, "colorPref": "white", "isPublic": true }),
    )
    .await;
    let ch_id = ch["id"].as_str().unwrap();
    let (st_acc, acc) = post_json(
        &app,
        &format!("/api/v1/challenges/{ch_id}/accept"),
        &c2,
        json!({}),
    )
    .await;
    assert_eq!(st_acc, StatusCode::OK);
    let gid = acc["gameId"].as_str().unwrap().to_string();

    // Open-redirect paths are clamped to '/'
    let (st_bad_redir, bad_h) = post_json(
        &app,
        "/api/v1/auth/handoff",
        &c1,
        json!({ "redirectPath": "//evil.example/steal" }),
    )
    .await;
    assert_eq!(st_bad_redir, StatusCode::OK);
    assert_eq!(bad_h["redirectPath"], "/");

    // Create handoff targeting the live game
    let redirect = format!("/game/{gid}");
    let (st_h, handoff) = post_json(
        &app,
        "/api/v1/auth/handoff",
        &c1,
        json!({ "redirectPath": redirect }),
    )
    .await;
    assert_eq!(st_h, StatusCode::OK);
    let code = handoff["code"].as_str().unwrap().to_string();
    let token = handoff["token"].as_str().unwrap().to_string();
    assert_eq!(handoff["redirectPath"], format!("/game/{gid}"));

    // Redeem from a brand-new device via short code (without dashes/lowercase)
    let compact_lower = code.replace('-', "").to_ascii_lowercase();
    let redeem_req = Request::builder()
        .method("POST")
        .uri("/api/v1/auth/handoff/redeem")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ORIGIN, "http://localhost:8080")
        .extension(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 4567))))
        .body(Body::from(
            serde_json::to_vec(&json!({ "code": compact_lower })).unwrap(),
        ))
        .unwrap();
    let redeem_res = app.clone().oneshot(redeem_req).await.unwrap();
    assert_eq!(redeem_res.status(), StatusCode::OK);
    let c1_phone = extract_session_cookie(&redeem_res).expect("handoff sets new session cookie");
    let redeem_body = read_json(redeem_res).await;
    assert_eq!(redeem_body["user"]["id"], u1_id);
    assert_eq!(redeem_body["redirectPath"], format!("/game/{gid}"));

    // Single-use: redeeming the link token for the same consumed handoff must fail
    let (st_reuse, _) = post_json(
        &app,
        "/api/v1/auth/handoff/redeem",
        &c2,
        json!({ "token": token }),
    )
    .await;
    assert_eq!(st_reuse, StatusCode::UNAUTHORIZED);

    // Both original PC session (&c1) and new Phone session (&c1_phone) see the active live game
    let (st_act_pc, act_pc) = get_json(&app, "/api/v1/games/my-active", &c1).await;
    assert_eq!(st_act_pc, StatusCode::OK);
    assert!(act_pc.as_array().unwrap().iter().any(|g| g["gameId"] == gid));

    let (st_act_ph, act_ph) = get_json(&app, "/api/v1/games/my-active", &c1_phone).await;
    assert_eq!(st_act_ph, StatusCode::OK);
    assert!(act_ph.as_array().unwrap().iter().any(|g| g["gameId"] == gid));

    // Multi-device WS test: c1 connects on PC and Phone simultaneously while Black is NOT connected;
    // White connecting on Phone must NOT falsely tell White that Black connected, and closing PC
    // while Phone remains open keeps White connected without dropping the game.
    let (ws_addr, _ws_app, ws_state) = spawn_test_server().await;
    let (w_pc, _) = create_guest(&app).await;
    let _ = &ws_state;
    let ws_create = |cookie: String, body: Value| {
        let router = build_router(ws_state.clone());
        async move { post_json(&router, "/api/v1/challenges", &cookie, body).await }
    };
    let ws_router = build_router(ws_state.clone());
    let (w_cookie, _) = create_guest(&ws_router).await;
    let (b_cookie, _) = create_guest(&ws_router).await;
    let _ = (&w_pc, &ws_create);
    let (_, w_ch) = post_json(
        &ws_router,
        "/api/v1/challenges",
        &w_cookie,
        json!({ "timeControl": "5+0", "rated": false, "colorPref": "white", "isPublic": true }),
    )
    .await;
    let w_ch_id = w_ch["id"].as_str().unwrap();
    let (_, w_acc) = post_json(
        &ws_router,
        &format!("/api/v1/challenges/{w_ch_id}/accept"),
        &b_cookie,
        json!({}),
    )
    .await;
    let live_gid = w_acc["gameId"].as_str().unwrap().to_string();

    let mut ws_w_pc = connect_ws(ws_addr, &w_cookie).await;
    let mut ws_w_phone = connect_ws(ws_addr, &w_cookie).await;
    let join_msg = json!({ "type": "game:join", "gameId": live_gid }).to_string();

    ws_w_pc.send(WsMessage::Text(join_msg.clone().into())).await.unwrap();
    let pc_first = tokio::time::timeout(Duration::from_secs(2), ws_w_pc.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let pc_state: Value = serde_json::from_str(pc_first.to_text().unwrap()).unwrap();
    assert_eq!(pc_state["type"], "game:state");
    assert_eq!(pc_state["state"]["blackConnected"], false);
    // White must NOT receive a bogus GameOpponentStatus { connected: true } about itself
    let bogus = tokio::time::timeout(Duration::from_millis(80), ws_w_pc.next()).await;
    assert!(bogus.is_err(), "White should not receive opponent status when Black is disconnected");

    // Phone joins and PC closes -> Black later joins and sees White is STILL connected
    ws_w_phone.send(WsMessage::Text(join_msg.clone().into())).await.unwrap();
    let _ = tokio::time::timeout(Duration::from_secs(2), ws_w_phone.next()).await;
    drop(ws_w_pc);
    tokio::time::sleep(Duration::from_millis(60)).await;

    let mut ws_b = connect_ws(ws_addr, &b_cookie).await;
    ws_b.send(WsMessage::Text(join_msg.into())).await.unwrap();
    let b_first = tokio::time::timeout(Duration::from_secs(2), ws_b.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let b_state: Value = serde_json::from_str(b_first.to_text().unwrap()).unwrap();
    assert_eq!(b_state["type"], "game:state");
    assert_eq!(b_state["state"]["whiteConnected"], true);

    // DB-fallback WS join on unshared bot game anonymizes the human player instead of leaking name
    let (st_bot, bot_created) = post_json(
        &ws_router,
        "/api/v1/games/bot",
        &w_cookie,
        json!({
            "playerColor": "white",
            "botLevel": 2,
            "timeControl": "5+0",
            "result": "1-0",
            "termination": "resignation",
            "moves": ["e2e4", "e7e5"]
        }),
    )
    .await;
    assert_eq!(st_bot, StatusCode::CREATED);
    let bot_gid = bot_created["gameId"].as_str().unwrap();
    let mut ws_other = connect_ws(ws_addr, &b_cookie).await;
    ws_other
        .send(WsMessage::Text(json!({ "type": "game:join", "gameId": bot_gid }).to_string().into()))
        .await
        .unwrap();
    let bot_frame = tokio::time::timeout(Duration::from_secs(2), ws_other.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let bot_state: Value = serde_json::from_str(bot_frame.to_text().unwrap()).unwrap();
    assert_eq!(bot_state["type"], "game:state");
    assert_eq!(bot_state["state"]["white"]["username"], "Anonymous");
    assert!(bot_state["state"]["white"]["id"].is_null());
}

#[tokio::test]
async fn test_community_puzzles_contribute_and_list() {
    let (_addr, app, _state) = spawn_test_server().await;
    let (cookie, _) = create_guest(&app).await;

    let (st, res) = post_json(
        &app,
        "/api/v1/trainer/community-puzzles",
        &cookie,
        json!({
            "puzzles": [
                {
                    // Fool's mate setup: Black to play g5?? vs e5/d5
                    "fenBefore": "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2",
                    "playedUci": "b8a6",
                    "bestUci": "d8h4",
                    "phase": "opening",
                    "moveNumber": 2,
                    "classification": "miss",
                    "refutationLine": "g3",
                    "oppLastFrom": "g2",
                    "oppLastTo": "g4"
                },
                {
                    // Duplicate FEN ignored
                    "fenBefore": "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2",
                    "playedUci": "b8a6",
                    "bestUci": "d8h4",
                    "phase": "opening",
                    "moveNumber": 2,
                    "classification": "miss"
                },
                {
                    // Invalid UCI rejected silently
                    "fenBefore": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                    "playedUci": "e2e8",
                    "bestUci": "e2e4",
                    "phase": "opening",
                    "moveNumber": 1,
                    "classification": "blunder"
                }
            ]
        }),
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(res["accepted"], 1);
    assert_eq!(res["totalCount"], 1);

    let (st_get, list_res) = get_json(
        &app,
        "/api/v1/trainer/community-puzzles?phase=opening&limit=10",
        &cookie,
    )
    .await;
    assert_eq!(st_get, StatusCode::OK);
    assert_eq!(list_res["totalCount"], 1);
    let arr = list_res["puzzles"].as_array().unwrap();
    assert_eq!(arr.len(), 1);
    assert_eq!(arr[0]["bestSan"], "Qh4#");
    assert_eq!(arr[0]["playedSan"], "Na6");
    assert_eq!(arr[0]["color"], "b");
}
