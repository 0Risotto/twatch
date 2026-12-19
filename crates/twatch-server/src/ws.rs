//! WebSocket live-state transport.

use std::time::Duration;

use axum::extract::State;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::response::Response;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::time::interval;

use twatch_core::domain::playback::{PlaybackCommand, PlaybackSeekRequest, PlaybackSnapshot};
use twatch_core::domain::plugin::{PluginSummary, PluginUiSlot};
use twatch_core::gateway::{DownloadSnapshot, GatewayEvent, SessionSnapshot, ToastLevel};

use crate::state::AppState;

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum WsFrame {
    Snapshot {
        revision: u64,
        session: Option<SessionSnapshot>,
        downloads: Vec<DownloadSnapshot>,
    },
    Session {
        revision: u64,
        session: Option<SessionSnapshot>,
    },
    Downloads {
        revision: u64,
        downloads: Vec<DownloadSnapshot>,
    },
    Toast {
        revision: u64,
        level: ToastLevel,
        message: String,
    },
    PlaybackCommands {
        client_id: String,
        session_id: String,
        commands: Vec<PlaybackCommand>,
    },
    PlaybackSeekDecision {
        request_id: String,
        allow: bool,
        position: Option<f64>,
        reason: Option<String>,
    },
    PluginUi {
        revision: u64,
        slots: Vec<PluginUiSlot>,
    },
    Plugins {
        revision: u64,
        plugins: Vec<PluginSummary>,
        slots: Vec<PluginUiSlot>,
    },
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum WsInput {
    #[serde(rename = "playback.state")]
    PlaybackState { state: Box<PlaybackSnapshot> },
    #[serde(rename = "playback.seekRequest")]
    PlaybackSeekRequest {
        request_id: String,
        client_id: String,
        session_id: String,
        from: f64,
        to: f64,
        #[serde(default)]
        source: String,
    },
}

fn text_frame(frame: &WsFrame) -> Option<Message> {
    serde_json::to_string(frame).ok().map(|json| Message::Text(json.into()))
}

fn snapshot_frame(state: &AppState) -> WsFrame {
    WsFrame::Snapshot {
        revision: state.gateway.revision(),
        session: state.gateway.session(),
        downloads: state.gateway.downloads(),
    }
}

/// `/api/ws` upgrade handler.
pub async fn ws_handler(ws: WebSocketUpgrade, State(state): State<AppState>) -> Response {
    ws.on_upgrade(move |socket| handle_socket(socket, state))
}

async fn handle_socket(socket: WebSocket, state: AppState) {
    let (mut sender, mut receiver) = socket.split();
    let mut events = state.gateway.subscribe();

    if let Some(frame) = text_frame(&snapshot_frame(&state))
        && sender.send(frame).await.is_err()
    {
        return;
    }
    let initial_ui = state.plugins.ui_slots();
    if let Some(frame) = text_frame(&WsFrame::Plugins {
        revision: state.gateway.revision(),
        plugins: state.plugins.summaries(),
        slots: initial_ui.clone(),
    }) && sender.send(frame).await.is_err()
    {
        return;
    }
    let mut last_ui = Some(initial_ui);

    let mut heartbeat = interval(Duration::from_secs(20));
    heartbeat.tick().await;
    let mut last_client_id: Option<String> = None;

    loop {
        tokio::select! {
            event = events.recv() => {
                let frame = match event {
                    Ok(envelope) => match envelope.event {
                        GatewayEvent::SessionChanged => WsFrame::Session {
                            revision: envelope.revision,
                            session: state.gateway.session(),
                        },
                        GatewayEvent::DownloadsChanged => WsFrame::Downloads {
                            revision: envelope.revision,
                            downloads: state.gateway.downloads(),
                        },
                        GatewayEvent::Toast { level, message } => WsFrame::Toast {
                            revision: envelope.revision,
                            level,
                            message,
                        },
                        GatewayEvent::PluginsChanged => {
                            let slots = state.plugins.ui_slots();
                            last_ui = Some(slots.clone());
                            WsFrame::Plugins {
                                revision: envelope.revision,
                                plugins: state.plugins.summaries(),
                                slots,
                            }
                        }
                    },
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        // The client is behind. A full snapshot is cheaper than
                        // replaying a burst of deltas, and the revision guard on
                        // the client keeps ordering safe.
                        snapshot_frame(&state)
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                };
                if let Some(message) = text_frame(&frame)
                    && sender.send(message).await.is_err()
                {
                    break;
                }
            }
            incoming = receiver.next() => {
                match incoming {
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(Message::Ping(payload))) => {
                        if sender.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Pong(_))) | Some(Ok(Message::Binary(_))) => {}
                    Some(Ok(Message::Text(text))) => {
                        let input = match serde_json::from_str::<WsInput>(text.as_str()) {
                            Ok(input) => input,
                            Err(error) => {
                                tracing::debug!("ignoring invalid WebSocket frame: {error}");
                                continue;
                            }
                        };
                        match input {
                            WsInput::PlaybackState { state: snapshot } => {
                                let snapshot = state.gateway.update_playback(*snapshot);
                                last_client_id = Some(snapshot.client_id.clone());
                                let result = state.plugins.dispatch_playback_state(&snapshot).await;
                                let ui = state.plugins.ui_slots();
                                if last_ui.as_ref() != Some(&ui) {
                                    last_ui = Some(ui.clone());
                                    if let Some(frame) = text_frame(&WsFrame::PluginUi {
                                        revision: state.gateway.revision(),
                                        slots: ui,
                                    })
                                        && sender.send(frame).await.is_err()
                                    {
                                        break;
                                    }
                                }
                                if !result.commands.is_empty()
                                    && let Some(frame) = text_frame(&WsFrame::PlaybackCommands {
                                        client_id: snapshot.client_id,
                                        session_id: snapshot.session_id,
                                        commands: result.commands,
                                    })
                                    && sender.send(frame).await.is_err()
                                {
                                    break;
                                }
                            }
                            WsInput::PlaybackSeekRequest {
                                request_id,
                                client_id,
                                session_id,
                                from,
                                to,
                                source,
                            } => {
                                let request = PlaybackSeekRequest {
                                    client_id,
                                    session_id,
                                    from,
                                    to,
                                    source,
                                };
                                let decision = state.plugins.check_seek(&request).await;
                                if let Some(frame) = text_frame(&WsFrame::PlaybackSeekDecision {
                                    request_id,
                                    allow: decision.allow,
                                    position: decision.position,
                                    reason: decision.reason,
                                })
                                    && sender.send(frame).await.is_err()
                                {
                                    break;
                                }
                            }
                        }
                    }
                    Some(Err(_)) => break,
                }
            }
            _ = heartbeat.tick() => {
                if sender.send(Message::Ping(Vec::new().into())).await.is_err() {
                    break;
                }
            }
        }
    }

    if let Some(client_id) = last_client_id
        && let Some(mut snapshot) = state.gateway.playback_session(&client_id)
        && snapshot.active
    {
        snapshot.active = false;
        snapshot.paused = true;
        let snapshot = state.gateway.update_playback(snapshot);
        let _ = state.plugins.dispatch_playback_state(&snapshot).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_plugin_frames() {
        let frame = WsFrame::Plugins { revision: 3, plugins: Vec::new(), slots: Vec::new() };
        let value = serde_json::to_value(&frame).unwrap();
        assert_eq!(value["type"], "plugins");
        assert_eq!(value["revision"], 3);
        assert_eq!(value["plugins"], serde_json::json!([]));
        assert_eq!(value["slots"], serde_json::json!([]));
    }

    #[test]
    fn parses_client_playback_frames() {
        let state =
            serde_json::to_value(PlaybackSnapshot::inactive("client-1", "download:1")).unwrap();
        let input: WsInput =
            serde_json::from_value(serde_json::json!({ "type": "playback.state", "state": state }))
                .unwrap();
        assert!(matches!(input, WsInput::PlaybackState { .. }));

        let input: WsInput = serde_json::from_value(serde_json::json!({
            "type": "playback.seekRequest",
            "requestId": "req-1",
            "clientId": "client-1",
            "sessionId": "download:1",
            "from": 10.0,
            "to": 30.0,
            "source": "user"
        }))
        .unwrap();
        assert!(matches!(input, WsInput::PlaybackSeekRequest { .. }));
    }

    #[test]
    fn serializes_playback_frames_in_camel_case() {
        let frame = WsFrame::PlaybackSeekDecision {
            request_id: "req-1".into(),
            allow: false,
            position: None,
            reason: Some("blocked".into()),
        };
        let value = serde_json::to_value(&frame).unwrap();
        assert_eq!(value["type"], "playbackSeekDecision");
        assert_eq!(value["requestId"], "req-1");
        assert_eq!(value["allow"], false);

        let frame = WsFrame::PlaybackCommands {
            client_id: "client-1".into(),
            session_id: "download:1".into(),
            commands: vec![PlaybackCommand::Seek { position: 12.0 }],
        };
        let value = serde_json::to_value(&frame).unwrap();
        assert_eq!(value["type"], "playbackCommands");
        assert_eq!(value["clientId"], "client-1");
        assert_eq!(value["commands"][0]["command"], "seek");
    }
}
