use crate::{
    auth::session::require_session_user,
    game::{
        types::{ClientWsMessage, ServerWsMessage, WsErrorCode},
        RealtimeState,
    },
    middleware::client_ip::ClientIp,
    models::UserRow,
    AppState,
};
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        State,
    },
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use axum_extra::extract::cookie::CookieJar;
use serde::Serialize;
use std::{
    collections::HashSet,
    net::IpAddr,
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tokio::sync::mpsc;

const MAX_WS_MESSAGE_BYTES: usize = 16 * 1024;

#[derive(Serialize)]
struct CapacityErrorBody {
    error: CapacityErrorInner,
}

#[derive(Serialize)]
struct CapacityErrorInner {
    code: &'static str,
    message: String,
}

struct WsConnectionGuard {
    realtime: RealtimeState,
    ip: IpAddr,
}

impl Drop for WsConnectionGuard {
    fn drop(&mut self) {
        self.realtime.ws_total.fetch_sub(1, Ordering::SeqCst);
        let realtime = self.realtime.clone();
        let ip = self.ip;
        tokio::spawn(async move {
            let mut map = realtime.ws_per_ip.lock().await;
            if let Some(count) = map.get_mut(&ip) {
                *count = count.saturating_sub(1);
                if *count == 0 {
                    map.remove(&ip);
                }
            }
        });
    }
}

pub async fn ws_handler(
    State(state): State<AppState>,
    jar: CookieJar,
    ClientIp(client_ip): ClientIp,
    ws: WebSocketUpgrade,
) -> Response {
    let (_session, user) = match require_session_user(&state, &jar).await {
        Ok(res) => res,
        Err(err) => return err.into_response(),
    };

    // Enforce total and per-IP WebSocket connection caps
    {
        let mut per_ip = state.realtime.ws_per_ip.lock().await;
        let total = state.realtime.ws_total.load(Ordering::SeqCst);
        let ip_count = per_ip.get(&client_ip).copied().unwrap_or(0);

        if total >= state.config.max_ws_connections_total
            || ip_count >= state.config.max_ws_connections_per_ip
        {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(CapacityErrorBody {
                    error: CapacityErrorInner {
                        code: "CAPACITY_REACHED",
                        message: "WebSocket connection limit reached".to_string(),
                    },
                }),
            )
                .into_response();
        }

        state.realtime.ws_total.fetch_add(1, Ordering::SeqCst);
        *per_ip.entry(client_ip).or_insert(0) += 1;
    }

    let guard = WsConnectionGuard {
        realtime: state.realtime.clone(),
        ip: client_ip,
    };

    ws.max_message_size(MAX_WS_MESSAGE_BYTES)
        .max_frame_size(MAX_WS_MESSAGE_BYTES)
        .on_upgrade(move |socket| handle_socket(socket, state, user, guard))
}

async fn handle_socket(
    mut socket: WebSocket,
    state: AppState,
    user: UserRow,
    _guard: WsConnectionGuard,
) {
    let conn_id = state.realtime.next_connection_id();
    let (tx, mut rx) = mpsc::channel::<ServerWsMessage>(128);
    let mut joined_games: HashSet<String> = HashSet::new();

    state.realtime.register_ws_user(&user.id, conn_id, tx.clone()).await;

    let mut rate_window_start = Instant::now();
    let mut rate_count: u32 = 0;

    loop {
        tokio::select! {
            outbound = rx.recv() => {
                match outbound {
                    Some(msg) => {
                        match serde_json::to_string(&msg) {
                            Ok(json) => {
                                if socket.send(Message::Text(json)).await.is_err() {
                                    break;
                                }
                            }
                            Err(err) => {
                                tracing::error!(error = %err, "failed to serialize WS message");
                            }
                        }
                    }
                    None => break,
                }
            }
            inbound = socket.recv() => {
                let Some(Ok(frame)) = inbound else {
                    break;
                };

                match frame {
                    Message::Close(_) => break,
                    Message::Ping(payload) => {
                        if socket.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Message::Pong(_) => {}
                    Message::Binary(_) => {
                        let _ = tx.try_send(ServerWsMessage::Error {
                            code: WsErrorCode::InvalidPayload,
                            message: "Binary frames are not supported".to_string(),
                            game_id: None,
                        });
                    }
                    Message::Text(text) => {
                        if text.len() > MAX_WS_MESSAGE_BYTES {
                            let _ = tx.try_send(ServerWsMessage::Error {
                                code: WsErrorCode::InvalidPayload,
                                message: "Message exceeds 16 KB limit".to_string(),
                                game_id: None,
                            });
                            continue;
                        }

                        let now = Instant::now();
                        if now.duration_since(rate_window_start) >= Duration::from_secs(1) {
                            rate_window_start = now;
                            rate_count = 1;
                        } else {
                            rate_count += 1;
                            if rate_count > state.config.rate_limit_rps {
                                let _ = tx.try_send(ServerWsMessage::Error {
                                    code: WsErrorCode::RateLimited,
                                    message: "Rate limit exceeded".to_string(),
                                    game_id: None,
                                });
                                continue;
                            }
                        }

                        let parsed: ClientWsMessage = match serde_json::from_str(&text) {
                            Ok(m) => m,
                            Err(_) => {
                                let _ = tx.try_send(ServerWsMessage::Error {
                                    code: WsErrorCode::InvalidPayload,
                                    message: "Invalid WebSocket message payload".to_string(),
                                    game_id: None,
                                });
                                continue;
                            }
                        };

                        handle_client_message(
                            parsed,
                            &state.realtime,
                            conn_id,
                            &user.id,
                            &user.username,
                            &tx,
                            &mut joined_games,
                        )
                        .await;
                    }
                }
            }
        }
    }

    // Cleanup on disconnect
    state.realtime.lobby_subs.write().await.remove(&conn_id);
    for game_id in joined_games {
        state.realtime.leave_game(&game_id, conn_id).await;
    }
    state.realtime.unregister_ws_user(&user.id, conn_id).await;
}

async fn handle_client_message(
    msg: ClientWsMessage,
    realtime: &RealtimeState,
    conn_id: u64,
    user_id: &str,
    username: &str,
    tx: &mpsc::Sender<ServerWsMessage>,
    joined_games: &mut HashSet<String>,
) {
    match msg {
        ClientWsMessage::Ping => {
            let _ = tx.try_send(ServerWsMessage::Pong);
        }
        ClientWsMessage::LobbySubscribe => {
            realtime.lobby_subs.write().await.insert(conn_id, tx.clone());
            match realtime.lobby_snapshot().await {
                Ok(snap) => {
                    let _ = tx.try_send(ServerWsMessage::LobbySnapshot {
                        online_count: snap.online_count,
                        open_challenges: snap.open_challenges,
                        active_games: snap.active_games,
                        recent_games: snap.recent_games,
                    });
                }
                Err(err) => {
                    tracing::error!(error = %err, "failed to load lobby snapshot");
                }
            }
        }
        ClientWsMessage::LobbyUnsubscribe => {
            realtime.lobby_subs.write().await.remove(&conn_id);
        }
        ClientWsMessage::GameJoin { game_id } => {
            if let Err((code, message)) =
                realtime.join_game(&game_id, conn_id, user_id, tx.clone()).await
            {
                let _ = tx.try_send(ServerWsMessage::Error {
                    code,
                    message,
                    game_id: Some(game_id),
                });
            } else {
                joined_games.insert(game_id);
            }
        }
        ClientWsMessage::GameLeave { game_id } => {
            joined_games.remove(&game_id);
            realtime.leave_game(&game_id, conn_id).await;
        }
        ClientWsMessage::GameMove { game_id, uci, seq } => {
            if let Err((code, message)) =
                realtime.apply_move(&game_id, user_id, &uci, seq).await
            {
                let _ = tx.try_send(ServerWsMessage::GameMoveRejected {
                    game_id: game_id.clone(),
                    seq,
                    reason: message.clone(),
                });
                let _ = tx.try_send(ServerWsMessage::Error {
                    code,
                    message,
                    game_id: Some(game_id),
                });
            }
        }
        ClientWsMessage::GameResign { game_id } => {
            if let Err((code, message)) = realtime.resign_game(&game_id, user_id).await {
                let _ = tx.try_send(ServerWsMessage::Error {
                    code,
                    message,
                    game_id: Some(game_id),
                });
            }
        }
        ClientWsMessage::GameDrawOffer { game_id } => {
            if let Err((code, message)) = realtime.offer_draw(&game_id, user_id).await {
                let _ = tx.try_send(ServerWsMessage::Error {
                    code,
                    message,
                    game_id: Some(game_id),
                });
            }
        }
        ClientWsMessage::GameDrawAccept { game_id } => {
            if let Err((code, message)) = realtime.accept_draw(&game_id, user_id).await {
                let _ = tx.try_send(ServerWsMessage::Error {
                    code,
                    message,
                    game_id: Some(game_id),
                });
            }
        }
        ClientWsMessage::GameDrawDecline { game_id } => {
            if let Err((code, message)) = realtime.decline_draw(&game_id, user_id).await {
                let _ = tx.try_send(ServerWsMessage::Error {
                    code,
                    message,
                    game_id: Some(game_id),
                });
            }
        }
        ClientWsMessage::GameTakebackOffer { game_id } => {
            if let Err((code, message)) = realtime.offer_takeback(&game_id, user_id).await {
                let _ = tx.try_send(ServerWsMessage::Error {
                    code,
                    message,
                    game_id: Some(game_id),
                });
            }
        }
        ClientWsMessage::GameTakebackAccept { game_id } => {
            if let Err((code, message)) = realtime.accept_takeback(&game_id, user_id).await {
                let _ = tx.try_send(ServerWsMessage::Error {
                    code,
                    message,
                    game_id: Some(game_id),
                });
            }
        }
        ClientWsMessage::GameTakebackDecline { game_id } => {
            if let Err((code, message)) = realtime.decline_takeback(&game_id, user_id).await {
                let _ = tx.try_send(ServerWsMessage::Error {
                    code,
                    message,
                    game_id: Some(game_id),
                });
            }
        }
        ClientWsMessage::GameTakebackCancel { game_id } => {
            if let Err((code, message)) = realtime.cancel_takeback(&game_id, user_id).await {
                let _ = tx.try_send(ServerWsMessage::Error {
                    code,
                    message,
                    game_id: Some(game_id),
                });
            }
        }
        ClientWsMessage::GameRematchOffer { game_id } => {
            if let Err((code, message)) = realtime.offer_rematch(&game_id, user_id).await {
                let _ = tx.try_send(ServerWsMessage::Error {
                    code,
                    message,
                    game_id: Some(game_id),
                });
            }
        }
        ClientWsMessage::GameRematchAccept { game_id } => {
            if let Err((code, message)) = realtime.accept_rematch(&game_id, user_id).await {
                let _ = tx.try_send(ServerWsMessage::Error {
                    code,
                    message,
                    game_id: Some(game_id),
                });
            }
        }
        ClientWsMessage::GameChat { game_id, text } => {
            if let Err((code, message)) =
                realtime.send_chat(&game_id, user_id, username, &text).await
            {
                let _ = tx.try_send(ServerWsMessage::Error {
                    code,
                    message,
                    game_id: Some(game_id),
                });
            }
        }
    }
}
