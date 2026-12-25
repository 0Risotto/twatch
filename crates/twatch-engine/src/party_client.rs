//! Outbound guest HTTP/WS client for remote watch-party hosts.

use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use tokio::sync::mpsc;
use tokio::time::interval;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

use twatch_core::domain::common::routes;
use twatch_party::{PartyEvent, PartyRoomSnapshot, now_ms};

/// Callbacks used by the guest websocket loop to report host state changes.
pub trait GuestClientSink: Send + Sync + 'static {
    fn set_error(&self, code: &str, message: String);
    fn set_snapshot(&self, code: &str, room: PartyRoomSnapshot);
    fn record_clock_sample(&self, code: &str, client_sent_at_ms: u64, server_time_ms: u64);
}

fn remote_error_message(text: &str, fallback: &str) -> String {
    serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|value| {
            value.pointer("/error/message").and_then(|v| v.as_str()).map(str::to_owned)
        })
        .unwrap_or_else(|| fallback.to_owned())
}

pub async fn remote_join(
    remote_base: &str,
    code: &str,
    invite: &str,
    client_id: &str,
    name: &str,
) -> Result<PartyRoomSnapshot, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|error| format!("Could not create HTTP client: {error}"))?;
    let response = client
        .post(format!("{remote_base}{}", routes::PARTY_GUEST_JOIN))
        .bearer_auth(invite)
        .json(&serde_json::json!({ "code": code, "clientId": client_id, "name": name }))
        .send()
        .await
        .map_err(|error| format!("Could not reach the party host: {error}"))?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(remote_error_message(&text, "The party host rejected the invite"));
    }
    serde_json::from_str::<PartyRoomSnapshot>(&text)
        .map_err(|error| format!("Invalid party host response: {error}"))
}

pub async fn remote_leave(remote_base: &str, code: &str, invite: &str, client_id: &str) {
    let Ok(client) = reqwest::Client::builder().timeout(Duration::from_secs(5)).build() else {
        return;
    };
    let _ = client
        .post(format!("{remote_base}{}", routes::PARTY_GUEST_LEAVE))
        .bearer_auth(invite)
        .json(&serde_json::json!({ "code": code, "clientId": client_id }))
        .send()
        .await;
}

pub async fn guest_remote_ws_loop<S: GuestClientSink>(
    sink: S,
    remote_base: String,
    code: String,
    invite: String,
    client_id: String,
    mut input_rx: mpsc::UnboundedReceiver<String>,
) {
    let ws_base = if let Some(rest) = remote_base.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = remote_base.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        sink.set_error(&code, "Unsupported party host URL".into());
        return;
    };
    let url = format!(
        "{ws_base}{}?code={}&clientId={}",
        routes::PARTY_GUEST_WS,
        url::form_urlencoded::byte_serialize(code.as_bytes()).collect::<String>(),
        url::form_urlencoded::byte_serialize(client_id.as_bytes()).collect::<String>()
    );
    let mut request = match url.into_client_request() {
        Ok(request) => request,
        Err(error) => {
            sink.set_error(&code, format!("Invalid party host URL: {error}"));
            return;
        }
    };
    let Ok(header_value) =
        tokio_tungstenite::tungstenite::http::HeaderValue::from_str(&format!("Bearer {invite}"))
    else {
        sink.set_error(&code, "Invalid guest invite token".into());
        return;
    };
    request
        .headers_mut()
        .insert(tokio_tungstenite::tungstenite::http::header::AUTHORIZATION, header_value);
    let (socket, _) = match tokio_tungstenite::connect_async(request).await {
        Ok(result) => result,
        Err(error) => {
            sink.set_error(&code, format!("Could not connect to the party host: {error}"));
            return;
        }
    };
    let (mut sink_ws, mut stream) = socket.split();
    let mut ping = interval(Duration::from_secs(20));
    ping.tick().await;
    let mut clock_ping = interval(Duration::from_secs(3));
    let mut clock_seq = 0_u64;
    loop {
        tokio::select! {
            incoming = stream.next() => {
                match incoming {
                    Some(Ok(WsMessage::Text(text))) => {
                        let Ok(value) = serde_json::from_str::<serde_json::Value>(text.as_str()) else {
                            continue;
                        };
                        match value.get("type").and_then(|v| v.as_str()) {
                            Some("snapshot") => {
                                if let Ok(PartyEvent::Snapshot { room }) = serde_json::from_str::<PartyEvent>(text.as_str()) {
                                    sink.set_snapshot(&code, *room);
                                }
                            }
                            Some("pong") => {
                                if let (Some(sent), Some(server)) = (
                                    value.get("clientSentAtMs").and_then(|v| v.as_u64()),
                                    value.get("serverTimeMs").and_then(|v| v.as_u64()),
                                ) {
                                    sink.record_clock_sample(&code, sent, server);
                                }
                            }
                            Some("closed") => {
                                let reason = value
                                    .get("reason")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("The watch party ended")
                                    .to_owned();
                                sink.set_error(&code, reason);
                                break;
                            }
                            _ => {}
                        }
                    }
                    Some(Ok(WsMessage::Ping(payload))) => {
                        let _ = sink_ws.send(WsMessage::Pong(payload)).await;
                    }
                    Some(Ok(WsMessage::Close(_))) | None => {
                        sink.set_error(&code, "Disconnected from the party host".into());
                        break;
                    }
                    Some(Err(error)) => {
                        sink.set_error(&code, format!("Party connection error: {error}"));
                        break;
                    }
                    _ => {}
                }
            }
            outbound = input_rx.recv() => {
                match outbound {
                    Some(line) => {
                        if sink_ws.send(WsMessage::Text(line.into())).await.is_err() {
                            sink.set_error(&code, "Disconnected from the party host".into());
                            break;
                        }
                    }
                    None => break,
                }
            }
            _ = clock_ping.tick() => {
                clock_seq = clock_seq.wrapping_add(1);
                let message = serde_json::json!({
                    "type": "ping",
                    "id": format!("clock-{clock_seq}"),
                    "clientSentAtMs": now_ms(),
                });
                if sink_ws.send(WsMessage::Text(message.to_string().into())).await.is_err() {
                    sink.set_error(&code, "Disconnected from the party host".into());
                    break;
                }
            }
            _ = ping.tick() => {
                if sink_ws.send(WsMessage::Ping(Vec::new().into())).await.is_err() {
                    sink.set_error(&code, "Disconnected from the party host".into());
                    break;
                }
            }
        }
    }
}
