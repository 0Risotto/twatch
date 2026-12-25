use std::time::Duration;

use axum::Json;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, mpsc};
use tokio::time::interval;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

use twatch_core::gateway::{DownloadSnapshot, LibraryEntry};
use twatch_party::{
    MAX_RATE, MIN_RATE, PartyAction, PartyError, PartyEvent, PartyHeartbeat, PartyMediaInput,
    PartyMediaSource, PartyQueueItem, PartyRoomSnapshot, PartyStatus, PartyTorrentFallback,
    normalize_code, now_ms,
};

use super::dto::{
    AttachPartyMediaRequest, CreatePartyRequest, GuestJoinRequest, GuestLeaveRequest,
    InvitePartyRequest, JoinPartyRequest, LeavePartyRequest,
};
use crate::auth;
use crate::error::ApiError;
use crate::routes::paths;
use crate::state::{AppState, GuestLocalMedia, GuestSession};

const MAX_WS_MESSAGE_BYTES: usize = 8192;

fn ensure_enabled(state: &AppState) -> Result<(), ApiError> {
    if state.gateway.config().watch_party_enabled {
        Ok(())
    } else {
        Err(ApiError::from(PartyError::Disabled))
    }
}

fn ensure_guest_room(state: &AppState, headers: &HeaderMap, code: &str) -> Result<(), ApiError> {
    let normalized =
        normalize_code(code).map_err(|_| ApiError::bad_request("Invalid party room code"))?;
    let Some(grant) = auth::guest_grant(state, headers) else {
        return Err(ApiError::forbidden("A guest invite is required"));
    };
    if normalized != grant.room_code {
        return Err(ApiError::forbidden("Guest invite is for a different party"));
    }
    Ok(())
}

pub async fn create_party(
    State(state): State<AppState>,
    Json(request): Json<CreatePartyRequest>,
) -> Result<Json<PartyRoomSnapshot>, ApiError> {
    if !state.gateway.config().watch_party_enabled {
        state.gateway.update_watch_party_enabled(true)?;
    }
    let snapshot = state.party.create(&request.client_id, &request.name)?;
    Ok(Json(snapshot))
}

fn torrent_media_input(
    download: &DownloadSnapshot,
    request: &AttachPartyMediaRequest,
) -> Result<PartyMediaInput, ApiError> {
    let mut queue: Vec<PartyQueueItem> = download
        .queue
        .iter()
        .map(|item| PartyQueueItem { index: item.index, name: item.name.clone(), size: item.size })
        .collect();
    if queue.is_empty() {
        queue.push(PartyQueueItem {
            index: download.file_index,
            name: download.file_names.first().cloned().unwrap_or_else(|| download.label.clone()),
            size: download.total_size,
        });
    }
    let queue_index = queue.iter().position(|item| item.index == download.file_index).unwrap_or(0);
    if download.url.trim().is_empty() {
        return Err(ApiError::bad_request("This media has no shareable torrent link"));
    }
    let filename = download
        .file_names
        .first()
        .cloned()
        .unwrap_or_else(|| request.filename.clone().unwrap_or_else(|| download.label.clone()));
    Ok(PartyMediaInput {
        title: request
            .title
            .clone()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| download.torrent_name.clone()),
        subtitle: request
            .subtitle
            .clone()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| download.label.clone()),
        filename,
        queue,
        queue_index,
        source: PartyMediaSource::Torrent {
            url: download.url.clone(),
            torrent_name: download.torrent_name.clone(),
        },
    })
}

fn file_basename(name: &str) -> &str {
    name.rsplit(['/', '\\']).next().unwrap_or(name)
}

fn library_torrent_fallback(
    state: &AppState,
    entry: &LibraryEntry,
) -> Option<PartyTorrentFallback> {
    for download in state.gateway.downloads() {
        if download.url.trim().is_empty() {
            continue;
        }
        let queue_match = download.queue.iter().find(|item| {
            item.size == entry.size
                && (file_basename(&item.name) == entry.name || item.name.ends_with(&entry.name))
        });
        let file_index = if let Some(item) = queue_match {
            item.index
        } else if download.total_size == entry.size
            && (download.file_names.iter().any(|name| file_basename(name) == entry.name)
                || download.label == entry.name)
        {
            download.file_index
        } else {
            continue;
        };
        return Some(PartyTorrentFallback {
            url: download.url,
            torrent_name: download.torrent_name,
            file_index,
        });
    }
    None
}

fn library_media_input(
    state: &AppState,
    entry: LibraryEntry,
    request: &AttachPartyMediaRequest,
) -> Result<PartyMediaInput, ApiError> {
    let fingerprint = state
        .gateway
        .library_fingerprint(&entry.id)
        .ok_or_else(|| ApiError::bad_request("Could not read a local media fingerprint"))?;
    let torrent = library_torrent_fallback(state, &entry);
    let queue = vec![PartyQueueItem { index: 0, name: entry.name.clone(), size: entry.size }];
    Ok(PartyMediaInput {
        title: request
            .title
            .clone()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| entry.name.clone()),
        subtitle: request
            .subtitle
            .clone()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "Local file".into()),
        filename: entry.name.clone(),
        queue,
        queue_index: 0,
        source: PartyMediaSource::LocalFile {
            fingerprint,
            file_name: entry.name,
            file_size: entry.size,
            torrent,
        },
    })
}

pub async fn attach_party_media(
    State(state): State<AppState>,
    Json(request): Json<AttachPartyMediaRequest>,
) -> Result<Json<PartyRoomSnapshot>, ApiError> {
    ensure_enabled(&state)?;
    let source_id = request.source_id.as_str();
    let media = if let Some(raw_id) = source_id.strip_prefix("download:") {
        let id: u64 =
            raw_id.parse().map_err(|_| ApiError::bad_request("Invalid media source id"))?;
        let download = state
            .gateway
            .downloads()
            .into_iter()
            .find(|download| download.id == id)
            .ok_or_else(|| ApiError::bad_request("The active download was not found"))?;
        torrent_media_input(&download, &request)?
    } else if let Some(id) = source_id.strip_prefix("library:") {
        let entry = state
            .gateway
            .library()
            .into_iter()
            .find(|entry| entry.id == id)
            .ok_or_else(|| ApiError::bad_request("The active local file was not found"))?;
        library_media_input(&state, entry, &request)?
    } else {
        return Err(ApiError::bad_request("Unsupported party media source"));
    };
    let snapshot = state.party.attach_media(
        &request.code,
        &request.client_id,
        media,
        request.position.unwrap_or(0.0).max(0.0),
        request.paused.unwrap_or(true),
        request.rate.unwrap_or(1.0).clamp(MIN_RATE, MAX_RATE),
    )?;
    Ok(Json(snapshot))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyInviteResponse {
    pub token: String,
    pub path: String,
    pub url: Option<String>,
}

pub async fn invite_party(
    State(state): State<AppState>,
    Json(request): Json<InvitePartyRequest>,
) -> Result<Json<PartyInviteResponse>, ApiError> {
    ensure_enabled(&state)?;
    let code = normalize_code(&request.code)?;
    if !state.party.is_owner(&code, &request.client_id) {
        return Err(ApiError::forbidden("Only the room owner can create an invite"));
    }
    let token = state.create_guest_grant(&code);
    let path = format!("/join/{code}?invite={token}");
    if state.tunnel.live_url().is_none()
        && let Err(error) = state.tunnel.ensure_running().await
        && state.public_base_url().is_none()
    {
        return Err(ApiError::bad_request(error));
    }
    let url = state.public_base_url().map(|base| format!("{base}{path}"));
    Ok(Json(PartyInviteResponse { token, path, url }))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinPartyResponse {
    pub role: String,
    pub code: String,
    pub room: PartyRoomSnapshot,
    pub remote_url: Option<String>,
}

fn parse_invite_link(input: &str) -> Result<(String, String, String), ApiError> {
    let parsed = url::Url::parse(input.trim())
        .map_err(|_| ApiError::bad_request("Paste the full party invite link"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(ApiError::bad_request("Party invite links must use http:// or https://"));
    }
    let code_raw = parsed
        .path()
        .strip_prefix("/join/")
        .or_else(|| parsed.path().strip_prefix("/join"))
        .map(|value| value.trim_matches('/'))
        .filter(|value| !value.is_empty() && !value.contains('/'))
        .ok_or_else(|| ApiError::bad_request("Paste the full party invite link"))?;
    let code = normalize_code(code_raw).map_err(|_| ApiError::bad_request("Invalid party link"))?;
    let invite = parsed
        .query_pairs()
        .find(|(key, _)| key == "invite")
        .map(|(_, value)| value.into_owned())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| ApiError::bad_request("The party link is missing its invite token"))?;
    let remote_base = parsed.origin().ascii_serialization();
    Ok((remote_base, code, invite))
}

fn remote_error_message(text: &str, fallback: &str) -> String {
    serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|value| {
            value.pointer("/error/message").and_then(|v| v.as_str()).map(str::to_owned)
        })
        .unwrap_or_else(|| fallback.to_owned())
}

async fn remote_join(
    remote_base: &str,
    code: &str,
    invite: &str,
    client_id: &str,
    name: &str,
) -> Result<PartyRoomSnapshot, ApiError> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|error| ApiError::bad_request(format!("Could not create HTTP client: {error}")))?;
    let response = client
        .post(format!("{remote_base}{}", paths::PARTY_GUEST_JOIN))
        .bearer_auth(invite)
        .json(&serde_json::json!({ "code": code, "clientId": client_id, "name": name }))
        .send()
        .await
        .map_err(|error| {
            ApiError::bad_request(format!("Could not reach the party host: {error}"))
        })?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        let message = remote_error_message(&text, "The party host rejected the invite");
        return Err(ApiError::new(StatusCode::BAD_REQUEST, message));
    }
    serde_json::from_str::<PartyRoomSnapshot>(&text)
        .map_err(|error| ApiError::bad_request(format!("Invalid party host response: {error}")))
}

async fn remote_leave(remote_base: &str, code: &str, invite: &str, client_id: &str) {
    let Ok(client) = reqwest::Client::builder().timeout(Duration::from_secs(5)).build() else {
        return;
    };
    let _ = client
        .post(format!("{remote_base}{}", paths::PARTY_GUEST_LEAVE))
        .bearer_auth(invite)
        .json(&serde_json::json!({ "code": code, "clientId": client_id }))
        .send()
        .await;
}

async fn guest_remote_ws_loop(
    state: AppState,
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
        state.set_guest_error(&code, "Unsupported party host URL".into());
        return;
    };
    let url = format!(
        "{ws_base}{}?code={}&clientId={}",
        paths::PARTY_GUEST_WS,
        url::form_urlencoded::byte_serialize(code.as_bytes()).collect::<String>(),
        url::form_urlencoded::byte_serialize(client_id.as_bytes()).collect::<String>()
    );
    let mut request = match url.into_client_request() {
        Ok(request) => request,
        Err(error) => {
            state.set_guest_error(&code, format!("Invalid party host URL: {error}"));
            return;
        }
    };
    let Ok(header_value) =
        tokio_tungstenite::tungstenite::http::HeaderValue::from_str(&format!("Bearer {invite}"))
    else {
        state.set_guest_error(&code, "Invalid guest invite token".into());
        return;
    };
    request
        .headers_mut()
        .insert(tokio_tungstenite::tungstenite::http::header::AUTHORIZATION, header_value);
    let (socket, _) = match tokio_tungstenite::connect_async(request).await {
        Ok(result) => result,
        Err(error) => {
            state.set_guest_error(&code, format!("Could not connect to the party host: {error}"));
            return;
        }
    };
    let (mut sink, mut stream) = socket.split();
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
                                    state.set_guest_snapshot(&code, *room);
                                }
                            }
                            Some("pong") => {
                                if let (Some(sent), Some(server)) = (
                                    value.get("clientSentAtMs").and_then(|v| v.as_u64()),
                                    value.get("serverTimeMs").and_then(|v| v.as_u64()),
                                ) {
                                    state.record_guest_clock_sample(&code, sent, server);
                                }
                            }
                            Some("closed") => {
                                let reason = value
                                    .get("reason")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("The watch party ended")
                                    .to_owned();
                                state.set_guest_error(&code, reason);
                                break;
                            }
                            _ => {}
                        }
                    }
                    Some(Ok(WsMessage::Ping(payload))) => {
                        let _ = sink.send(WsMessage::Pong(payload)).await;
                    }
                    Some(Ok(WsMessage::Close(_))) | None => {
                        state.set_guest_error(&code, "Disconnected from the party host".into());
                        break;
                    }
                    Some(Err(error)) => {
                        state.set_guest_error(&code, format!("Party connection error: {error}"));
                        break;
                    }
                    _ => {}
                }
            }
            outbound = input_rx.recv() => {
                match outbound {
                    Some(line) => {
                        if sink.send(WsMessage::Text(line.into())).await.is_err() {
                            state.set_guest_error(&code, "Disconnected from the party host".into());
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
                if sink.send(WsMessage::Text(message.to_string().into())).await.is_err() {
                    state.set_guest_error(&code, "Disconnected from the party host".into());
                    break;
                }
            }
            _ = ping.tick() => {
                if sink.send(WsMessage::Ping(Vec::new().into())).await.is_err() {
                    state.set_guest_error(&code, "Disconnected from the party host".into());
                    break;
                }
            }
        }
    }
}

pub async fn join_party(
    State(state): State<AppState>,
    Json(request): Json<JoinPartyRequest>,
) -> Result<Json<JoinPartyResponse>, ApiError> {
    let (remote_base, code, invite) = parse_invite_link(&request.invite_url)?;
    if request.client_id.is_empty() || request.client_id.len() > 128 {
        return Err(ApiError::bad_request("Invalid party client id"));
    }
    let name = request.name.trim();
    if name.is_empty() || name.chars().count() > 32 {
        return Err(ApiError::bad_request("Choose a party name up to 32 characters"));
    }
    // Drop any previous guest connection on this local app.
    let previous = state.guest_session.lock().unwrap_or_else(|e| e.into_inner()).take();
    if let Some(previous) = previous {
        previous.task.abort();
        remote_leave(
            &previous.remote_base,
            &previous.code,
            &previous.invite_token,
            &previous.client_id,
        )
        .await;
    }
    let snapshot = remote_join(&remote_base, &code, &invite, &request.client_id, name).await?;
    if !state.gateway.config().watch_party_enabled {
        state.gateway.update_watch_party_enabled(true)?;
    }
    let (input_tx, input_rx) = mpsc::unbounded_channel();
    let (events, _) = broadcast::channel(128);
    let task = tokio::spawn(guest_remote_ws_loop(
        state.clone(),
        remote_base.clone(),
        code.clone(),
        invite.clone(),
        request.client_id.clone(),
        input_rx,
    ));
    {
        let mut guard = state.guest_session.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(GuestSession {
            remote_base: remote_base.clone(),
            code: code.clone(),
            invite_token: invite,
            client_id: request.client_id,
            name: name.to_owned(),
            snapshot: Some(snapshot.clone()),
            local_media: None,
            resolved_key: None,
            clock_offset_ms: 0,
            clock_rtt_ms: 0,
            clock_samples: Vec::new(),
            input_tx,
            events,
            task,
            error: None,
        });
    }
    Ok(Json(JoinPartyResponse {
        role: "guest".into(),
        code,
        room: snapshot,
        remote_url: Some(remote_base),
    }))
}

pub async fn leave_party(
    State(state): State<AppState>,
    Json(request): Json<LeavePartyRequest>,
) -> Result<Json<super::dto::OkResponse>, ApiError> {
    let guest = {
        let mut guard = state.guest_session.lock().unwrap_or_else(|e| e.into_inner());
        if guard.as_ref().is_some_and(|session| {
            request.code.as_deref().is_none_or(|code| code.eq_ignore_ascii_case(&session.code))
        }) {
            guard.take()
        } else {
            None
        }
    };
    if let Some(session) = guest {
        session.task.abort();
        remote_leave(
            &session.remote_base,
            &session.code,
            &session.invite_token,
            &session.client_id,
        )
        .await;
        let _ = session
            .events
            .send(PartyEvent::Closed { code: session.code, reason: "Left the watch party".into() });
        return Ok(Json(super::dto::OkResponse { ok: true }));
    }
    if let Some(code) = request.code.as_deref() {
        state.party.leave(code, &request.client_id)?;
    }
    Ok(Json(super::dto::OkResponse { ok: true }))
}

pub async fn guest_join(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<GuestJoinRequest>,
) -> Result<Json<PartyRoomSnapshot>, ApiError> {
    ensure_enabled(&state)?;
    ensure_guest_room(&state, &headers, &request.code)?;
    let snapshot = state.party.join(&request.code, &request.client_id, &request.name)?;
    Ok(Json(snapshot))
}

pub async fn guest_leave(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(request): Json<GuestLeaveRequest>,
) -> Result<Json<super::dto::OkResponse>, ApiError> {
    ensure_enabled(&state)?;
    ensure_guest_room(&state, &headers, &request.code)?;
    state.party.leave(&request.code, &request.client_id)?;
    Ok(Json(super::dto::OkResponse { ok: true }))
}

fn library_response(
    entry: LibraryEntry,
    room: PartyRoomSnapshot,
    snapshot: &PartyRoomSnapshot,
    key: String,
) -> GuestLocalMedia {
    let queue = snapshot.media.as_ref().map(|media| media.queue.clone()).unwrap_or_default();
    GuestLocalMedia {
        key,
        status: "ready".into(),
        progress: 1.0,
        error: None,
        download: None,
        library_entry: Some(entry.clone()),
        library_entries: vec![entry],
        queue_index: room.playback.queue_index,
        queue,
    }
}

fn download_response(
    download: DownloadSnapshot,
    room: PartyRoomSnapshot,
    snapshot: &PartyRoomSnapshot,
    key: String,
) -> GuestLocalMedia {
    let ready = download.media.stream_path.is_some() || download.complete;
    let queue = snapshot.media.as_ref().map(|media| media.queue.clone()).unwrap_or_default();
    GuestLocalMedia {
        key,
        status: if ready { "ready".into() } else { "downloading".into() },
        progress: if download.complete { 1.0 } else { download.progress.clamp(0.0, 1.0) },
        error: None,
        download: Some(download),
        library_entry: None,
        library_entries: Vec::new(),
        queue_index: room.playback.queue_index,
        queue,
    }
}

fn replace_guest_media(
    state: &AppState,
    media: Option<GuestLocalMedia>,
    resolved_key: Option<String>,
) {
    let mut guard = state.guest_session.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(session) = guard.as_mut() {
        if let Some(media) = media {
            session.local_media = Some(media);
            session.resolved_key = resolved_key;
        } else {
            session.local_media = None;
            session.resolved_key = resolved_key;
        }
    }
}

async fn verify_local_media(state: &AppState, entry: &LibraryEntry) -> bool {
    let Some(path) = state.gateway.library_file_path(&entry.id) else {
        return false;
    };
    let path_string = path.to_string_lossy().into_owned();
    state.transcode.probe(&path_string, None).await.duration.is_some()
}

async fn resolve_guest_media(state: &AppState) -> Result<(), ApiError> {
    let Some((room, existing_key, existing_media)) = ({
        let guard = state.guest_session.lock().unwrap_or_else(|e| e.into_inner());
        guard.as_ref().map(|session| {
            (session.snapshot.clone(), session.resolved_key.clone(), session.local_media.clone())
        })
    }) else {
        return Ok(());
    };
    let Some(room) = room else {
        return Ok(());
    };
    let Some(media) = room.media.as_ref() else {
        replace_guest_media(state, None, None);
        return Ok(());
    };
    let queue_index = room.playback.queue_index;
    let Some(target) = media.queue.get(queue_index) else {
        replace_guest_media(state, None, None);
        return Ok(());
    };
    let key = match &media.source {
        PartyMediaSource::Torrent { url, .. } => {
            format!("torrent:{url}:{queue_index}:{}", target.index)
        }
        PartyMediaSource::LocalFile { fingerprint, .. } => {
            format!("local:{fingerprint}:{queue_index}:{}", target.index)
        }
    };
    if existing_key.as_deref() == Some(key.as_str()) {
        // Refresh progress from the local gateway.
        let updated = {
            let guard = state.guest_session.lock().unwrap_or_else(|e| e.into_inner());
            guard.as_ref().and_then(|session| session.local_media.clone())
        };
        if let Some(mut local) = updated {
            if let Some(id) = local.download.as_ref().map(|download| download.id)
                && let Some(download) =
                    state.gateway.downloads().into_iter().find(|item| item.id == id)
            {
                let ready = download.media.stream_path.is_some() || download.complete;
                local.download = Some(download);
                local.status = if ready { "ready".into() } else { "downloading".into() };
                local.progress = local
                    .download
                    .as_ref()
                    .map(|download| if download.complete { 1.0 } else { download.progress })
                    .unwrap_or(0.0);
            }
            let mut guard = state.guest_session.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(session) = guard.as_mut()
                && session.resolved_key.as_deref() == Some(key.as_str())
            {
                session.local_media = Some(local);
            }
        }
        let _ = existing_media;
        return Ok(());
    }

    let _ = state.gateway.rescan_library();
    let resolved: GuestLocalMedia = match &media.source {
        PartyMediaSource::Torrent { url, .. } => {
            let matched_entry =
                state.gateway.find_library_match_by_name_size(&target.name, target.size);
            let verified_entry = match matched_entry {
                Some(entry) if verify_local_media(state, &entry).await => Some(entry),
                _ => None,
            };
            if let Some(entry) = verified_entry {
                library_response(entry, room.clone(), &room, key.clone())
            } else {
                let existing =
                    state.gateway.downloads().into_iter().find(|download| {
                        download.url == *url && download.file_index == target.index
                    });
                let download_result: Result<DownloadSnapshot, String> = if let Some(download) =
                    existing
                {
                    Ok(download)
                } else {
                    let worked = async {
                        if state.gateway.current_session_url().as_deref() != Some(url.as_str()) {
                            state.gateway.preview(url).await.map_err(|error| error.to_string())?;
                        }
                        state.gateway.watch_file(target.index).map_err(|error| error.to_string())
                    }
                    .await;
                    match worked {
                        Ok(snapshot) => Ok(snapshot),
                        Err(error) => {
                            // If metadata failed but the exact local file exists, use it.
                            if let Some(entry) = state
                                .gateway
                                .find_library_match_by_name_size(&target.name, target.size)
                                && verify_local_media(state, &entry).await
                            {
                                let resolved =
                                    library_response(entry, room.clone(), &room, key.clone());
                                let mut guard =
                                    state.guest_session.lock().unwrap_or_else(|e| e.into_inner());
                                if let Some(session) = guard.as_mut() {
                                    session.local_media = Some(resolved);
                                    session.resolved_key = Some(key.clone());
                                }
                                return Ok(());
                            }
                            Err(error)
                        }
                    }
                };
                match download_result {
                    Ok(download) => download_response(download, room.clone(), &room, key.clone()),
                    Err(error) => GuestLocalMedia {
                        key: key.clone(),
                        status: "error".into(),
                        progress: 0.0,
                        error: Some(error),
                        download: None,
                        library_entry: None,
                        library_entries: Vec::new(),
                        queue_index,
                        queue: media.queue.clone(),
                    },
                }
            }
        }
        PartyMediaSource::LocalFile { fingerprint, file_size, torrent, .. } => {
            if let Some(entry) = state.gateway.find_local_match(fingerprint, *file_size) {
                library_response(entry, room.clone(), &room, key.clone())
            } else if let Some(fallback) = torrent {
                let existing = state.gateway.downloads().into_iter().find(|download| {
                    download.url == fallback.url && download.file_index == fallback.file_index
                });
                let result: Result<DownloadSnapshot, String> = if let Some(download) = existing {
                    Ok(download)
                } else {
                    async {
                        if state.gateway.current_session_url().as_deref()
                            != Some(fallback.url.as_str())
                        {
                            state
                                .gateway
                                .preview(&fallback.url)
                                .await
                                .map_err(|error| error.to_string())?;
                        }
                        state
                            .gateway
                            .watch_file(fallback.file_index)
                            .map_err(|error| error.to_string())
                    }
                    .await
                };
                match result {
                    Ok(download) => download_response(download, room.clone(), &room, key.clone()),
                    Err(error) => GuestLocalMedia {
                        key: key.clone(),
                        status: "error".into(),
                        progress: 0.0,
                        error: Some(format!(
                            "Could not start the torrent fallback for this local file: {error}"
                        )),
                        download: None,
                        library_entry: None,
                        library_entries: Vec::new(),
                        queue_index,
                        queue: media.queue.clone(),
                    },
                }
            } else {
                GuestLocalMedia {
                    key: key.clone(),
                    status: "missing".into(),
                    progress: 0.0,
                    error: Some(
                        "This file isn't in your local library yet. Add it there and rescan."
                            .into(),
                    ),
                    download: None,
                    library_entry: None,
                    library_entries: Vec::new(),
                    queue_index,
                    queue: media.queue.clone(),
                }
            }
        }
    };
    let resolved_key = key.clone();
    replace_guest_media(state, Some(resolved), Some(resolved_key));
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyStateResponse {
    pub enabled: bool,
    pub role: Option<String>,
    pub code: Option<String>,
    pub remote_url: Option<String>,
    pub room: Option<PartyRoomSnapshot>,
    pub local_media: Option<GuestLocalMedia>,
    pub error: Option<String>,
    pub server_time_ms: u64,
}

pub async fn party_state(
    State(state): State<AppState>,
) -> Result<Json<PartyStateResponse>, ApiError> {
    ensure_enabled(&state)?;
    resolve_guest_media(&state).await?;
    let enabled = state.gateway.config().watch_party_enabled;
    let guard = state.guest_session.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(session) = guard.as_ref() {
        return Ok(Json(PartyStateResponse {
            enabled,
            role: Some("guest".into()),
            code: Some(session.code.clone()),
            remote_url: Some(session.remote_base.clone()),
            room: session.snapshot.clone(),
            local_media: session.local_media.clone(),
            error: session.error.clone(),
            server_time_ms: now_ms(),
        }));
    }
    Ok(Json(PartyStateResponse {
        enabled,
        role: None,
        code: None,
        remote_url: None,
        room: None,
        local_media: None,
        error: None,
        server_time_ms: now_ms(),
    }))
}

pub async fn rescan_local_party(
    State(state): State<AppState>,
) -> Result<Json<PartyStateResponse>, ApiError> {
    let _ = state.gateway.rescan_library();
    {
        let mut guard = state.guest_session.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(session) = guard.as_mut() {
            session.resolved_key = None;
            session.local_media = None;
        }
    }
    party_state(State(state)).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartyWsQuery {
    #[serde(default)]
    pub code: Option<String>,
    #[serde(default)]
    pub client_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PartyWsInput {
    Heartbeat {
        position: f64,
        #[serde(default)]
        buffered_ahead: f64,
        queue_index: usize,
        status: PartyStatus,
        revision: u64,
        #[serde(default)]
        local_ready: bool,
        #[serde(default)]
        download_progress: f64,
        #[serde(default)]
        rate: Option<f64>,
    },
    Command {
        action: PartyAction,
    },
    Ping {
        id: String,
        client_sent_at_ms: u64,
    },
}

pub async fn party_ws(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    Query(query): Query<PartyWsQuery>,
) -> Result<Response, ApiError> {
    ensure_enabled(&state)?;
    let guest_session = {
        let guard = state.guest_session.lock().unwrap_or_else(|e| e.into_inner());
        guard.as_ref().and_then(|session| {
            let matches_code =
                query.code.as_deref().is_none_or(|code| code.eq_ignore_ascii_case(&session.code));
            matches_code.then(|| {
                (
                    session.code.clone(),
                    session.client_id.clone(),
                    session.snapshot.clone(),
                    session.events.subscribe(),
                    session.input_tx.clone(),
                )
            })
        })
    };
    if let Some((code, _client_id, snapshot, events, input_tx)) = guest_session {
        return Ok(ws.on_upgrade(move |socket| {
            handle_guest_local_socket(socket, snapshot, events, input_tx, code)
        }));
    }

    let Some(code) = query.code else {
        return Err(ApiError::bad_request("A party code is required"));
    };
    let client_id = query
        .client_id
        .filter(|value| !value.is_empty() && value.len() <= 128)
        .ok_or_else(|| ApiError::bad_request("Invalid party client id"))?;
    Ok(ws.on_upgrade(move |socket| handle_host_socket(socket, state, code, client_id)))
}

fn error_frame(message: &str) -> Message {
    let json = serde_json::json!({ "type": "error", "message": message });
    Message::Text(json.to_string().into())
}

fn text_frame(event: &PartyEvent) -> Option<Message> {
    serde_json::to_string(event).ok().map(|json| Message::Text(json.into()))
}

async fn handle_guest_local_socket(
    socket: WebSocket,
    snapshot: Option<PartyRoomSnapshot>,
    mut events: broadcast::Receiver<PartyEvent>,
    input_tx: mpsc::UnboundedSender<String>,
    code: String,
) {
    let (mut sender, mut receiver) = socket.split();
    if let Some(room) = snapshot
        && let Some(frame) = text_frame(&PartyEvent::Snapshot { room: Box::new(room) })
        && sender.send(frame).await.is_err()
    {
        return;
    }
    let mut ping = interval(Duration::from_secs(20));
    ping.tick().await;
    loop {
        tokio::select! {
            event = events.recv() => {
                match event {
                    Ok(event) => {
                        let closed = matches!(event, PartyEvent::Closed { .. });
                        if let Some(frame) = text_frame(&event) && sender.send(frame).await.is_err() {
                            break;
                        }
                        if closed {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = receiver.next() => {
                match incoming {
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(Message::Ping(payload))) => {
                        if sender.send(Message::Pong(payload)).await.is_err() { break; }
                    }
                    Some(Ok(Message::Pong(_))) | Some(Ok(Message::Binary(_))) => {}
                    Some(Ok(Message::Text(text))) => {
                        if text.len() > MAX_WS_MESSAGE_BYTES { continue; }
                        let Ok(input) = serde_json::from_str::<PartyWsInput>(text.as_str()) else {
                            let _ = sender.send(error_frame("Invalid party message")).await;
                            continue;
                        };
                        let line = match serde_json::to_string(&input) {
                            Ok(line) => line,
                            Err(_) => continue,
                        };
                        if input_tx.send(line).is_err() {
                            let _ = sender.send(error_frame("Disconnected from the party host")).await;
                            let _ = code;
                            break;
                        }
                    }
                    Some(Err(_)) => break,
                }
            }
            _ = ping.tick() => {
                if sender.send(Message::Ping(Vec::new().into())).await.is_err() { break; }
            }
        }
    }
}

async fn handle_host_socket(socket: WebSocket, state: AppState, code: String, client_id: String) {
    let (mut sender, mut receiver) = socket.split();
    let (snapshot, mut events) = match state.party.subscribe(&code, &client_id) {
        Ok(result) => result,
        Err(error) => {
            let _ = sender.send(error_frame(&error.to_string())).await;
            let _ = sender.send(Message::Close(None)).await;
            return;
        }
    };
    if let Some(frame) = text_frame(&PartyEvent::Snapshot { room: Box::new(snapshot) })
        && sender.send(frame).await.is_err()
    {
        state.party.leave(&code, &client_id).ok();
        return;
    }
    let mut ping = interval(Duration::from_secs(20));
    ping.tick().await;
    loop {
        tokio::select! {
            event = events.recv() => {
                match event {
                    Ok(event) => {
                        let closed = matches!(event, PartyEvent::Closed { .. });
                        if let Some(frame) = text_frame(&event) && sender.send(frame).await.is_err() { break; }
                        if closed { break; }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {}
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = receiver.next() => {
                match incoming {
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(Message::Ping(payload))) => {
                        if sender.send(Message::Pong(payload)).await.is_err() { break; }
                    }
                    Some(Ok(Message::Pong(_))) | Some(Ok(Message::Binary(_))) => {}
                    Some(Ok(Message::Text(text))) => {
                        if text.len() > MAX_WS_MESSAGE_BYTES { continue; }
                        let input = match serde_json::from_str::<PartyWsInput>(text.as_str()) {
                            Ok(input) => input,
                            Err(_) => {
                                let _ = sender.send(error_frame("Invalid party message")).await;
                                continue;
                            }
                        };
                        match input {
                            PartyWsInput::Heartbeat { position, buffered_ahead, queue_index, status, revision, local_ready, download_progress, rate } => {
                                let heartbeat = PartyHeartbeat { position, buffered_ahead, queue_index, status, revision, local_ready, download_progress, rate };
                                if let Err(error) = state.party.heartbeat(&code, &client_id, heartbeat) {
                                    if matches!(error, PartyError::NotMember) { break; }
                                    let _ = sender.send(error_frame(&error.to_string())).await;
                                }
                            }
                            PartyWsInput::Command { action } => {
                                if let Err(error) = state.party.command(&code, &client_id, action) {
                                    if matches!(error, PartyError::NotMember) { break; }
                                    let _ = sender.send(error_frame(&error.to_string())).await;
                                }
                            }
                            PartyWsInput::Ping { id, client_sent_at_ms } => {
                                let pong = serde_json::json!({
                                    "type": "pong",
                                    "id": id,
                                    "clientSentAtMs": client_sent_at_ms,
                                    "serverTimeMs": now_ms(),
                                });
                                if sender.send(Message::Text(pong.to_string().into())).await.is_err() {
                                    break;
                                }
                            }
                        }
                    }
                    Some(Err(_)) => break,
                }
            }
            _ = ping.tick() => {
                if sender.send(Message::Ping(Vec::new().into())).await.is_err() { break; }
            }
        }
    }
    state.party.leave(&code, &client_id).ok();
}

pub async fn guest_ws(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<PartyWsQuery>,
) -> Result<Response, ApiError> {
    ensure_enabled(&state)?;
    let code =
        query.code.clone().ok_or_else(|| ApiError::bad_request("A party code is required"))?;
    ensure_guest_room(&state, &headers, &code)?;
    let client_id = query
        .client_id
        .filter(|value| !value.is_empty() && value.len() <= 128)
        .ok_or_else(|| ApiError::bad_request("Invalid party client id"))?;
    Ok(ws.on_upgrade(move |socket| handle_host_socket(socket, state, code, client_id)))
}
