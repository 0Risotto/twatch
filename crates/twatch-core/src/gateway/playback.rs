use std::time::{SystemTime, UNIX_EPOCH};

use crate::domain::playback::PlaybackSnapshot;

use super::Gateway;

const PLAYBACK_SESSION_TTL_MS: u64 = 10 * 60 * 1000;

impl Gateway {
    /// Store the latest browser-reported playback snapshot for one client.
    pub fn update_playback(&self, mut snapshot: PlaybackSnapshot) -> PlaybackSnapshot {
        let now = now_ms();
        snapshot.updated_at_ms = now;
        let mut sessions = self.playback.write().unwrap_or_else(|e| e.into_inner());
        sessions.retain(|_, existing| {
            existing.active || now.saturating_sub(existing.updated_at_ms) < PLAYBACK_SESSION_TTL_MS
        });
        sessions.insert(snapshot.client_id.clone(), snapshot.clone());
        snapshot
    }

    #[must_use]
    pub fn playback_session(&self, client_id: &str) -> Option<PlaybackSnapshot> {
        self.playback.read().unwrap_or_else(|e| e.into_inner()).get(client_id).cloned()
    }

    #[must_use]
    pub fn playback_sessions(&self) -> Vec<PlaybackSnapshot> {
        self.playback.read().unwrap_or_else(|e| e.into_inner()).values().cloned().collect()
    }

    pub fn clear_playback(&self, client_id: &str) {
        self.playback.write().unwrap_or_else(|e| e.into_inner()).remove(client_id);
    }
}

fn now_ms() -> u64 {
    u64::try_from(SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis())
        .unwrap_or(u64::MAX)
}
