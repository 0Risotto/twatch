use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::broadcast;

use crate::types::{
    ACTION_LEAD_MS, ACTION_TTL_MS, BUFFER_HOLD_GRACE_MS, COMMAND_WINDOW_MS,
    MAX_COMMANDS_PER_WINDOW, MAX_MEMBERS, MAX_RATE, MAX_ROOMS, MEMBER_OFFLINE_MS, MEMBER_STALE_MS,
    MIN_RATE, PartyAction, PartyError, PartyEvent, PartyHeartbeat, PartyMedia, PartyMediaInput,
    PartyParticipant, PartyPendingAction, PartyPlayback, PartyRoomSnapshot, PartyStatus,
    PartyWaiting, RATE_TOLERANCE, READY_TOLERANCE_SECS, ROOM_TTL_MS, normalize_code, now_ms,
    validate_action,
};

const BROADCAST_CAPACITY: usize = 128;

struct Member {
    client_id: String,
    name: String,
    position: f64,
    buffered_ahead: f64,
    local_ready: bool,
    download_progress: f64,
    rate: Option<f64>,
    queue_index: usize,
    status: PartyStatus,
    revision: u64,
    updated_at_ms: u64,
    last_seen_ms: u64,
    last_heartbeat_ms: u64,
    recent_commands: VecDeque<u64>,
}

struct PendingState {
    id: String,
    requested_by: String,
    requested_by_name: String,
    action: PartyAction,
    automatic: bool,
    created_at_ms: u64,
    expires_at_ms: u64,
}

struct RoomState {
    code: String,
    owner_id: String,
    media: Option<PartyMedia>,
    playback: PartyPlayback,
    members: HashMap<String, Member>,
    pending: Option<PendingState>,
    /// Timestamp when a buffering participant was first noticed during playback.
    buffer_hold_since: Option<u64>,
    /// Set after the owner forces past a hold until everyone becomes ready again.
    hold_suppressed: bool,
    created_at_ms: u64,
}

struct Room {
    state: Mutex<RoomState>,
    events: broadcast::Sender<PartyEvent>,
}

impl Room {
    fn new(state: RoomState) -> Self {
        let (events, _) = broadcast::channel(BROADCAST_CAPACITY);
        Self { state: Mutex::new(state), events }
    }

    fn publish(&self, state: &RoomState, now: u64) {
        let _ = self.events.send(PartyEvent::Snapshot { room: Box::new(snapshot(state, now)) });
    }

    fn close(&self, reason: &str) {
        let code = self.state.lock().unwrap_or_else(|e| e.into_inner()).code.clone();
        let _ = self.events.send(PartyEvent::Closed { code, reason: reason.to_owned() });
    }
}

/// In-memory collaborative watch-party room manager.
pub struct PartyManager {
    rooms: Mutex<HashMap<String, Arc<Room>>>,
    next_action_id: AtomicU64,
}

impl Default for PartyManager {
    fn default() -> Self {
        Self::new()
    }
}

impl PartyManager {
    #[must_use]
    pub fn new() -> Self {
        Self { rooms: Mutex::new(HashMap::new()), next_action_id: AtomicU64::new(1) }
    }

    pub fn snapshot(&self, code: &str) -> Result<PartyRoomSnapshot, PartyError> {
        let code = normalize_code(code)?;
        let room = self.room(&code)?;
        let state = room.state.lock().unwrap_or_else(|e| e.into_inner());
        Ok(snapshot(&state, now_ms()))
    }

    pub fn is_owner(&self, code: &str, client_id: &str) -> bool {
        normalize_code(code).ok().and_then(|code| self.room(&code).ok()).is_some_and(|room| {
            let state = room.state.lock().unwrap_or_else(|e| e.into_inner());
            state.owner_id == client_id
        })
    }

    pub fn room_exists(&self, code: &str) -> bool {
        normalize_code(code).ok().is_some_and(|code| {
            self.rooms.lock().unwrap_or_else(|e| e.into_inner()).contains_key(&code)
        })
    }

    #[must_use]
    pub fn new_guest_token() -> String {
        uuid::Uuid::new_v4().simple().to_string()
    }

    #[must_use]
    pub fn room_codes(&self) -> Vec<String> {
        let mut codes: Vec<String> =
            self.rooms.lock().unwrap_or_else(|e| e.into_inner()).keys().cloned().collect();
        codes.sort();
        codes
    }

    pub fn create(&self, client_id: &str, name: &str) -> Result<PartyRoomSnapshot, PartyError> {
        validate_identity(client_id, name)?;
        let now = now_ms();
        let code = self.allocate_code()?;
        let mut members = HashMap::new();
        members.insert(
            client_id.to_owned(),
            Member {
                client_id: client_id.to_owned(),
                name: name.trim().to_owned(),
                position: 0.0,
                buffered_ahead: 0.0,
                local_ready: false,
                download_progress: 0.0,
                rate: None,
                queue_index: 0,
                status: PartyStatus::Loading,
                revision: 1,
                updated_at_ms: now,
                last_seen_ms: now,
                last_heartbeat_ms: now,
                recent_commands: VecDeque::new(),
            },
        );
        let state = RoomState {
            code: code.clone(),
            owner_id: client_id.to_owned(),
            media: None,
            playback: PartyPlayback {
                revision: 1,
                queue_index: 0,
                paused: true,
                position: 0.0,
                rate: 1.0,
                updated_at_ms: now,
                execute_at_ms: now,
            },
            members,
            pending: None,
            buffer_hold_since: None,
            hold_suppressed: false,
            created_at_ms: now,
        };
        let room = Arc::new(Room::new(state));
        let snapshot = {
            let state = room.state.lock().unwrap_or_else(|e| e.into_inner());
            snapshot(&state, now)
        };
        self.rooms.lock().unwrap_or_else(|e| e.into_inner()).insert(code, room);
        Ok(snapshot)
    }

    /// Attach the first media item to a lobby room. Only the owner can do this.
    pub fn attach_media(
        &self,
        code: &str,
        client_id: &str,
        media: PartyMediaInput,
        position: f64,
        paused: bool,
        rate: f64,
    ) -> Result<PartyRoomSnapshot, PartyError> {
        if !position.is_finite() || position < 0.0 || !rate.is_finite() {
            return Err(PartyError::InvalidCommand);
        }
        let code = normalize_code(code)?;
        let room = self.room(&code)?;
        let now = now_ms();
        let queue_index = media.queue_index;
        let media = PartyMedia::from_input(media)?;
        let rate = rate.clamp(MIN_RATE, MAX_RATE);
        let mut state = room.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.owner_id != client_id {
            return Err(PartyError::NotOwner);
        }
        if state.media.as_ref() == Some(&media) {
            return Ok(snapshot(&state, now));
        }
        state.media = Some(media);
        state.pending = None;
        state.buffer_hold_since = None;
        state.hold_suppressed = false;
        state.playback = PartyPlayback {
            revision: state.playback.revision.saturating_add(1),
            queue_index,
            paused,
            position,
            rate,
            updated_at_ms: now,
            execute_at_ms: now,
        };
        let revision = state.playback.revision;
        for member in state.members.values_mut() {
            if member.client_id == client_id {
                member.position = position;
                member.queue_index = queue_index;
                member.status = if paused { PartyStatus::Paused } else { PartyStatus::Playing };
                member.revision = revision;
            } else {
                member.status = PartyStatus::Loading;
                member.revision = 0;
            }
            member.last_seen_ms = now;
            member.updated_at_ms = now;
        }
        let result = snapshot(&state, now);
        room.publish(&state, now);
        Ok(result)
    }

    pub fn join(
        &self,
        code: &str,
        client_id: &str,
        name: &str,
    ) -> Result<PartyRoomSnapshot, PartyError> {
        validate_identity(client_id, name)?;
        let code = normalize_code(code)?;
        let room = self.room(&code)?;
        let now = now_ms();
        let mut state = room.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = state.members.get_mut(client_id) {
            existing.name = name.trim().to_owned();
            existing.last_seen_ms = now;
        } else {
            if state.members.len() >= MAX_MEMBERS {
                return Err(PartyError::RoomFull);
            }
            let queue_index = state.playback.queue_index;
            state.members.insert(
                client_id.to_owned(),
                Member {
                    client_id: client_id.to_owned(),
                    name: name.trim().to_owned(),
                    position: 0.0,
                    buffered_ahead: 0.0,
                    local_ready: false,
                    download_progress: 0.0,
                    rate: None,
                    queue_index,
                    status: PartyStatus::Loading,
                    revision: 0,
                    updated_at_ms: now,
                    last_seen_ms: now,
                    last_heartbeat_ms: now,
                    recent_commands: VecDeque::new(),
                },
            );
        }
        let snapshot = snapshot(&state, now);
        room.publish(&state, now);
        Ok(snapshot)
    }

    /// Subscribe a WebSocket connection to a room. The member must have been
    /// added with `create` or `join`.
    pub fn subscribe(
        &self,
        code: &str,
        client_id: &str,
    ) -> Result<(PartyRoomSnapshot, broadcast::Receiver<PartyEvent>), PartyError> {
        let code = normalize_code(code)?;
        let room = self.room(&code)?;
        let now = now_ms();
        let mut state = room.state.lock().unwrap_or_else(|e| e.into_inner());
        if !state.members.contains_key(client_id) {
            return Err(PartyError::NotMember);
        }
        if let Some(member) = state.members.get_mut(client_id) {
            member.last_seen_ms = now;
            member.last_heartbeat_ms = now;
        }
        let receiver = room.events.subscribe();
        let snapshot = snapshot(&state, now);
        room.publish(&state, now);
        Ok((snapshot, receiver))
    }

    pub fn leave(&self, code: &str, client_id: &str) -> Result<(), PartyError> {
        let code = normalize_code(code)?;
        let room = self.room(&code)?;
        let now = now_ms();
        let mut close = false;
        {
            let mut state = room.state.lock().unwrap_or_else(|e| e.into_inner());
            if !state.members.contains_key(client_id) {
                return Ok(());
            }
            if state.owner_id == client_id {
                close = true;
            } else {
                state.members.remove(client_id);
                if state.pending.as_ref().is_some_and(|p| p.requested_by == client_id) {
                    state.pending = None;
                }
                if state.members.is_empty() {
                    close = true;
                } else {
                    resolve_pending(&mut state, now);
                    maintain_buffer_hold(&mut state, now);
                    room.publish(&state, now);
                }
            }
        }
        if close
            && let Some(removed) =
                self.rooms.lock().unwrap_or_else(|e| e.into_inner()).remove(&code)
        {
            removed.close("The room owner ended the watch party");
        }
        Ok(())
    }

    pub fn heartbeat(
        &self,
        code: &str,
        client_id: &str,
        heartbeat: PartyHeartbeat,
    ) -> Result<PartyRoomSnapshot, PartyError> {
        if !heartbeat.position.is_finite()
            || heartbeat.position < 0.0
            || !heartbeat.buffered_ahead.is_finite()
            || heartbeat.buffered_ahead < 0.0
            || !heartbeat.download_progress.is_finite()
            || heartbeat
                .rate
                .is_some_and(|rate| !rate.is_finite() || !(MIN_RATE..=MAX_RATE).contains(&rate))
        {
            return Err(PartyError::InvalidCommand);
        }
        let code = normalize_code(code)?;
        let room = self.room(&code)?;
        let now = now_ms();
        let mut state = room.state.lock().unwrap_or_else(|e| e.into_inner());
        let Some(member) = state.members.get_mut(client_id) else {
            return Err(PartyError::NotMember);
        };
        let progress = heartbeat.download_progress.clamp(0.0, 1.0);
        let important_change = member.status != heartbeat.status
            || member.queue_index != heartbeat.queue_index
            || member.revision != heartbeat.revision
            || member.local_ready != heartbeat.local_ready
            || (member.download_progress - progress).abs() > 0.005
            || match (member.rate, heartbeat.rate) {
                (Some(left), Some(right)) => (left - right).abs() > 0.001,
                (None, None) => false,
                _ => true,
            };
        member.last_seen_ms = now;
        if now.saturating_sub(member.last_heartbeat_ms) < 100 && !important_change {
            return Ok(snapshot(&state, now));
        }
        member.last_heartbeat_ms = now;
        member.position = heartbeat.position;
        member.buffered_ahead = heartbeat.buffered_ahead.max(0.0);
        member.local_ready = heartbeat.local_ready;
        member.download_progress = progress;
        member.rate = heartbeat.rate;
        member.queue_index = heartbeat.queue_index;
        member.status = heartbeat.status;
        member.revision = heartbeat.revision;
        member.updated_at_ms = now;
        resolve_pending(&mut state, now);
        maintain_buffer_hold(&mut state, now);
        let snapshot = snapshot(&state, now);
        room.publish(&state, now);
        Ok(snapshot)
    }

    pub fn command(
        &self,
        code: &str,
        client_id: &str,
        action: PartyAction,
    ) -> Result<PartyRoomSnapshot, PartyError> {
        let code = normalize_code(code)?;
        let room = self.room(&code)?;
        let now = now_ms();
        let mut state = room.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.media.is_none()
            && !matches!(action, PartyAction::CancelPending | PartyAction::ForcePending)
        {
            return Err(PartyError::NoMedia);
        }
        let queue_len = state.media.as_ref().map_or(0, |media| media.queue.len());
        validate_action(&action, queue_len)?;
        ensure_action_target(&state, &action)?;
        {
            let Some(member) = state.members.get_mut(client_id) else {
                return Err(PartyError::NotMember);
            };
            let cutoff = now.saturating_sub(COMMAND_WINDOW_MS);
            while member.recent_commands.front().is_some_and(|at| *at < cutoff) {
                member.recent_commands.pop_front();
            }
            if member.recent_commands.len() >= MAX_COMMANDS_PER_WINDOW {
                return Err(PartyError::RateLimited);
            }
            member.recent_commands.push_back(now);
            member.last_seen_ms = now;
        }

        match action {
            PartyAction::CancelPending => {
                let Some(pending) = &state.pending else {
                    return Ok(snapshot(&state, now));
                };
                if pending.requested_by != client_id && state.owner_id != client_id {
                    return Err(PartyError::NotOwner);
                }
                state.pending = None;
                state.buffer_hold_since = None;
            }
            PartyAction::ForcePending => {
                if state.owner_id != client_id {
                    return Err(PartyError::NotOwner);
                }
                if let Some(pending) = state.pending.take() {
                    state.buffer_hold_since = None;
                    apply_action(&mut state, pending.action, now)?;
                    state.hold_suppressed = true;
                }
            }
            action => {
                if state.pending.as_ref().is_some_and(|pending| pending.automatic) {
                    match &action {
                        // The room is already waiting to auto-resume after a buffer hold.
                        PartyAction::Play => return Ok(snapshot(&state, now)),
                        PartyAction::Pause => {
                            state.pending = None;
                            state.buffer_hold_since = None;
                        }
                        _ => {
                            state.pending = None;
                            state.buffer_hold_since = None;
                        }
                    }
                }
                if state.pending.is_some() {
                    return Err(PartyError::PendingActionExists);
                }
                let needs_barrier = barrier_required(&state.playback, &action, now);
                if !needs_barrier {
                    apply_action(&mut state, action, now)?;
                } else {
                    let waiting = waiting_for(&state, now);
                    if waiting.is_empty() {
                        apply_action(&mut state, action, now)?;
                    } else {
                        let id = self.next_action_id.fetch_add(1, Ordering::SeqCst);
                        let name = state
                            .members
                            .get(client_id)
                            .map(|member| member.name.clone())
                            .unwrap_or_else(|| "Someone".into());
                        state.pending = Some(PendingState {
                            id: format!("action-{id}"),
                            requested_by: client_id.to_owned(),
                            requested_by_name: name,
                            action,
                            automatic: false,
                            created_at_ms: now,
                            expires_at_ms: now.saturating_add(ACTION_TTL_MS),
                        });
                    }
                }
            }
        }
        let snapshot = snapshot(&state, now);
        room.publish(&state, now);
        Ok(snapshot)
    }

    /// Periodic maintenance: expire pending actions, retire stale participants,
    /// drop expired rooms, and refresh roster drift/offline snapshots.
    pub fn tick(&self) {
        self.tick_at(now_ms());
    }

    pub fn tick_at(&self, now: u64) {
        let rooms: Vec<(String, Arc<Room>)> = {
            let rooms = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
            rooms.iter().map(|(code, room)| (code.clone(), Arc::clone(room))).collect()
        };
        let mut close_codes = Vec::new();
        for (code, room) in rooms {
            let mut state = room.state.lock().unwrap_or_else(|e| e.into_inner());
            if now.saturating_sub(state.created_at_ms) >= ROOM_TTL_MS {
                close_codes.push(code);
                continue;
            }
            let before = snapshot(&state, now);
            let stale: Vec<String> = state
                .members
                .iter()
                .filter(|(client_id, member)| {
                    **client_id != state.owner_id
                        && now.saturating_sub(member.last_seen_ms) >= MEMBER_OFFLINE_MS
                })
                .map(|(client_id, _)| client_id.clone())
                .collect();
            for client_id in stale {
                state.members.remove(&client_id);
            }
            resolve_pending(&mut state, now);
            maintain_buffer_hold(&mut state, now);
            let after = snapshot(&state, now);
            if after.pending != before.pending
                || after.participants != before.participants
                || before.playback.revision != after.playback.revision
            {
                room.publish(&state, now);
            } else if state.pending.is_some() {
                // Refresh expires/roster display while a barrier is active.
                room.publish(&state, now);
            }
        }
        for code in close_codes {
            if let Some(room) = self.rooms.lock().unwrap_or_else(|e| e.into_inner()).remove(&code) {
                room.close("Party room expired");
            }
        }
    }

    pub fn close_all(&self, reason: &str) {
        let rooms: Vec<Arc<Room>> = {
            let mut rooms = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
            rooms.drain().map(|(_, room)| room).collect()
        };
        for room in rooms {
            room.close(reason);
        }
    }

    fn room(&self, code: &str) -> Result<Arc<Room>, PartyError> {
        self.rooms
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(code)
            .cloned()
            .ok_or(PartyError::RoomNotFound)
    }

    fn allocate_code(&self) -> Result<String, PartyError> {
        const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        let rooms = self.rooms.lock().unwrap_or_else(|e| e.into_inner());
        if rooms.len() >= MAX_ROOMS {
            return Err(PartyError::TooManyRooms);
        }
        for _ in 0..32 {
            let bytes = uuid::Uuid::new_v4().into_bytes();
            let code: String = bytes
                .into_iter()
                .take(8)
                .map(|byte| ALPHABET[usize::from(byte) % ALPHABET.len()] as char)
                .collect();
            if !rooms.contains_key(&code) {
                return Ok(code);
            }
        }
        Err(PartyError::TooManyRooms)
    }
}

fn validate_identity(client_id: &str, name: &str) -> Result<(), PartyError> {
    let name = name.trim();
    if client_id.is_empty()
        || client_id.len() > 128
        || name.is_empty()
        || name.chars().count() > 32
        || name.chars().any(char::is_control)
    {
        return Err(PartyError::InvalidCommand);
    }
    Ok(())
}

fn ensure_action_target(state: &RoomState, action: &PartyAction) -> Result<(), PartyError> {
    match action {
        PartyAction::Next => {
            let Some(media) = state.media.as_ref() else {
                return Err(PartyError::NoMedia);
            };
            if state.playback.queue_index + 1 >= media.queue.len() {
                return Err(PartyError::InvalidCommand);
            }
        }
        PartyAction::Prev if state.playback.queue_index == 0 => {
            return Err(PartyError::InvalidCommand);
        }
        _ => {}
    }
    Ok(())
}

fn barrier_required(playback: &PartyPlayback, action: &PartyAction, now: u64) -> bool {
    match action {
        PartyAction::Play => playback.paused,
        PartyAction::Pause | PartyAction::CancelPending | PartyAction::ForcePending => false,
        PartyAction::Seek { position } => (playback.position_at(now) - *position).abs() > 1.0,
        PartyAction::SetRate { rate } => (playback.rate - *rate).abs() > 0.001,
        PartyAction::Next | PartyAction::Prev | PartyAction::Select { .. } => true,
    }
}

fn apply_action(state: &mut RoomState, action: PartyAction, now: u64) -> Result<(), PartyError> {
    ensure_action_target(state, &action)?;
    state.buffer_hold_since = None;
    state.hold_suppressed = false;
    let execute_at = now.saturating_add(ACTION_LEAD_MS);
    let current_position = state.playback.position_at(execute_at);
    state.playback.position = current_position;
    state.playback.updated_at_ms = execute_at;
    state.playback.execute_at_ms = execute_at;
    match action {
        PartyAction::Play => {
            state.playback.paused = false;
        }
        PartyAction::Pause => {
            state.playback.paused = true;
        }
        PartyAction::Seek { position } => {
            state.playback.position = position;
        }
        PartyAction::SetRate { rate } => {
            state.playback.rate = rate;
        }
        PartyAction::Next => {
            state.playback.queue_index += 1;
            state.playback.position = 0.0;
            state.playback.paused = false;
        }
        PartyAction::Prev => {
            state.playback.queue_index -= 1;
            state.playback.position = 0.0;
            state.playback.paused = false;
        }
        PartyAction::Select { queue_index } => {
            state.playback.queue_index = queue_index;
            state.playback.position = 0.0;
            state.playback.paused = false;
        }
        PartyAction::CancelPending | PartyAction::ForcePending => {
            return Err(PartyError::InvalidCommand);
        }
    }
    state.playback.revision = state.playback.revision.saturating_add(1);
    Ok(())
}

fn maintain_buffer_hold(state: &mut RoomState, now: u64) {
    let waiting_empty = waiting_for(state, now).is_empty();
    if state.hold_suppressed {
        if waiting_empty {
            state.hold_suppressed = false;
        }
        state.buffer_hold_since = None;
        return;
    }
    if state.pending.is_some() || state.media.is_none() || state.playback.paused {
        state.buffer_hold_since = None;
        return;
    }
    if waiting_empty {
        state.buffer_hold_since = None;
        return;
    }
    let since = *state.buffer_hold_since.get_or_insert(now);
    if now.saturating_sub(since) < BUFFER_HOLD_GRACE_MS {
        return;
    }

    // Freeze the shared timeline and wait for the slow participant. The
    // automatic pending Play resumes everyone once readiness returns, and the
    // owner can still Force or Cancel it.
    let execute_at = now.saturating_add(ACTION_LEAD_MS);
    state.playback.position = state.playback.position_at(execute_at);
    state.playback.paused = true;
    state.playback.updated_at_ms = execute_at;
    state.playback.execute_at_ms = execute_at;
    state.playback.revision = state.playback.revision.saturating_add(1);
    state.pending = Some(PendingState {
        id: format!("hold-{now}-{}", state.playback.revision),
        requested_by: state.owner_id.clone(),
        requested_by_name: "Watch party".into(),
        action: PartyAction::Play,
        automatic: true,
        created_at_ms: now,
        expires_at_ms: now.saturating_add(ACTION_TTL_MS),
    });
    state.buffer_hold_since = None;
}

fn resolve_pending(state: &mut RoomState, now: u64) {
    let Some(pending) = state.pending.as_ref() else {
        return;
    };
    if now >= pending.expires_at_ms {
        state.pending = None;
        state.buffer_hold_since = None;
        return;
    }
    let any_active = state.members.values().any(|member| member_status(member, now).is_active());
    if any_active && waiting_for(state, now).is_empty() {
        let Some(pending) = state.pending.take() else {
            return;
        };
        if apply_action(state, pending.action, now).is_err() {
            // The target became invalid while waiting (for example a queue
            // boundary); dropping the pending request is safest.
        }
    }
}

fn member_status(member: &Member, now: u64) -> PartyStatus {
    if now.saturating_sub(member.last_seen_ms) >= MEMBER_STALE_MS {
        PartyStatus::Offline
    } else {
        member.status
    }
}

fn member_ready(member: &Member, playback: &PartyPlayback, now: u64) -> bool {
    let status = member_status(member, now);
    if !status.is_active() || !member.local_ready {
        return false;
    }
    let expected = playback.position_at(now);
    let drift = (member.position - expected).abs();
    let status_ok = if playback.paused {
        matches!(status, PartyStatus::Paused | PartyStatus::Ready)
    } else {
        matches!(status, PartyStatus::Playing)
    };
    let rate_ok = member.rate.is_none_or(|rate| (rate - playback.rate).abs() <= RATE_TOLERANCE);
    status_ok
        && member.queue_index == playback.queue_index
        && member.revision >= playback.revision
        && drift <= READY_TOLERANCE_SECS
        && rate_ok
}

fn waiting_for(state: &RoomState, now: u64) -> Vec<PartyWaiting> {
    let mut waiting: Vec<PartyWaiting> = state
        .members
        .values()
        .filter_map(|member| {
            let status = member_status(member, now);
            if !status.is_active() || member_ready(member, &state.playback, now) {
                return None;
            }
            let expected = state.playback.position_at(now);
            Some(PartyWaiting {
                client_id: member.client_id.clone(),
                name: member.name.clone(),
                status,
                drift_seconds: member.position - expected,
                local_ready: member.local_ready,
                download_progress: member.download_progress,
                rate: member.rate,
            })
        })
        .collect();
    waiting.sort_by(|left, right| {
        left.download_progress
            .partial_cmp(&right.download_progress)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| left.name.to_ascii_lowercase().cmp(&right.name.to_ascii_lowercase()))
            .then_with(|| left.client_id.cmp(&right.client_id))
    });
    waiting
}

fn participant_snapshot(state: &RoomState, member: &Member, now: u64) -> PartyParticipant {
    let status = member_status(member, now);
    let expected = state.playback.position_at(now);
    PartyParticipant {
        client_id: member.client_id.clone(),
        name: member.name.clone(),
        position: member.position,
        buffered_ahead: member.buffered_ahead,
        queue_index: member.queue_index,
        status,
        revision: member.revision,
        drift_seconds: member.position - expected,
        ready: state.media.is_some() && member_ready(member, &state.playback, now),
        local_ready: member.local_ready,
        download_progress: member.download_progress,
        rate: member.rate,
        updated_at_ms: member.updated_at_ms,
        is_owner: state.owner_id == member.client_id,
    }
}

fn snapshot(state: &RoomState, now: u64) -> PartyRoomSnapshot {
    let mut participants: Vec<PartyParticipant> =
        state.members.values().map(|member| participant_snapshot(state, member, now)).collect();
    participants.sort_by(|left, right| {
        right
            .is_owner
            .cmp(&left.is_owner)
            .then_with(|| left.name.to_ascii_lowercase().cmp(&right.name.to_ascii_lowercase()))
            .then_with(|| left.client_id.cmp(&right.client_id))
    });
    let pending = state.pending.as_ref().map(|pending| PartyPendingAction {
        id: pending.id.clone(),
        requested_by: pending.requested_by.clone(),
        requested_by_name: pending.requested_by_name.clone(),
        action: pending.action.clone(),
        automatic: pending.automatic,
        created_at_ms: pending.created_at_ms,
        expires_at_ms: pending.expires_at_ms,
        waiting_for: waiting_for(state, now),
    });
    PartyRoomSnapshot {
        code: state.code.clone(),
        owner_id: state.owner_id.clone(),
        media: state.media.clone(),
        playback: state.playback.clone(),
        participants,
        pending,
        created_at_ms: state.created_at_ms,
        server_time_ms: now,
    }
}
