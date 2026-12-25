//! Collaborative watch-party rooms with a metadata-only media descriptor,
//! participant progress heartbeats, and readiness barriers for disruptive
//! controls. Media bytes are never carried by this crate.

mod manager;
pub mod types;

pub use manager::PartyManager;
pub use types::{
    MAX_RATE, MIN_RATE, PartyAction, PartyError, PartyEvent, PartyHeartbeat, PartyMedia,
    PartyMediaInput, PartyMediaSource, PartyParticipant, PartyPendingAction, PartyPlayback,
    PartyQueueItem, PartyRoomSnapshot, PartyStatus, PartyTorrentFallback, PartyWaiting,
    normalize_code, now_ms, validate_action,
};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::BUFFER_HOLD_GRACE_MS;

    fn media() -> PartyMediaInput {
        PartyMediaInput {
            title: "Test Torrent".into(),
            subtitle: "Episode 1".into(),
            filename: "episode-1.mp4".into(),
            queue: vec![
                PartyQueueItem { index: 0, name: "Episode 1".into(), size: 100 },
                PartyQueueItem { index: 1, name: "Episode 2".into(), size: 100 },
            ],
            queue_index: 0,
            source: PartyMediaSource::Torrent {
                url: "magnet:?xt=urn:btih:test".into(),
                torrent_name: "Test Torrent".into(),
            },
        }
    }

    fn heartbeat(
        revision: u64,
        position: f64,
        status: PartyStatus,
        local_ready: bool,
        download_progress: f64,
    ) -> PartyHeartbeat {
        PartyHeartbeat {
            position,
            buffered_ahead: 30.0,
            queue_index: 0,
            status,
            revision,
            local_ready,
            download_progress,
            rate: None,
        }
    }

    fn start(
        manager: &PartyManager,
        client: &str,
        name: &str,
        media: PartyMediaInput,
        position: f64,
        paused: bool,
        rate: f64,
    ) -> PartyRoomSnapshot {
        let room = manager.create(client, name).unwrap();
        manager.attach_media(&room.code, client, media, position, paused, rate).unwrap()
    }

    #[test]
    fn timeline_anchors_position_and_rate() {
        let playback = PartyPlayback {
            revision: 1,
            queue_index: 0,
            paused: false,
            position: 10.0,
            rate: 1.5,
            updated_at_ms: 1_000,
            execute_at_ms: 1_000,
        };
        assert!((playback.position_at(1_000) - 10.0).abs() < f64::EPSILON);
        assert!((playback.position_at(3_000) - 13.0).abs() < f64::EPSILON);
        let paused = PartyPlayback { paused: true, ..playback };
        assert!((paused.position_at(10_000) - 10.0).abs() < f64::EPSILON);
    }

    #[test]
    fn commands_schedule_a_shared_execution_anchor() {
        let manager = PartyManager::new();
        let created = start(&manager, "client-1", "Alex", media(), 0.0, true, 1.0);
        let rev = created.playback.revision;
        manager
            .heartbeat(
                &created.code,
                "client-1",
                heartbeat(rev, 0.0, PartyStatus::Paused, true, 1.0),
            )
            .unwrap();
        let now = now_ms();
        let playing = manager.command(&created.code, "client-1", PartyAction::Play).unwrap();
        assert!(playing.playback.execute_at_ms >= now);
        assert!(!playing.playback.paused);
        let later = playing.playback.execute_at_ms + 2_000;
        assert!((playing.playback.position_at(later) - 2.0).abs() < 0.001);
    }

    #[test]
    fn join_creates_room_and_owner_can_end_it() {
        let manager = PartyManager::new();
        let created = start(&manager, "client-1", "Alex", media(), 12.0, true, 1.0);
        assert_eq!(created.code.len(), 8);
        assert_eq!(created.participants.len(), 1);
        assert!(created.participants[0].is_owner);

        let joined = manager.join(&created.code, "client-2", "Sam").unwrap();
        assert_eq!(joined.participants.len(), 2);

        manager.leave(&created.code, "client-1").unwrap();
        assert!(manager.room_codes().is_empty());
    }

    #[test]
    fn disruptive_seek_waits_for_least_progressed_member() {
        let manager = PartyManager::new();
        let created = start(&manager, "client-1", "Alex", media(), 10.0, true, 1.0);
        let code = created.code.clone();
        manager.join(&code, "client-2", "Sam").unwrap();
        let rev = created.playback.revision;

        manager
            .heartbeat(&code, "client-1", heartbeat(rev, 10.0, PartyStatus::Paused, true, 1.0))
            .unwrap();
        manager
            .heartbeat(&code, "client-2", heartbeat(rev, 10.0, PartyStatus::Playing, false, 0.4))
            .unwrap();

        let pending =
            manager.command(&code, "client-2", PartyAction::Seek { position: 120.0 }).unwrap();
        let pending_action = pending.pending.expect("seek should wait");
        assert_eq!(pending_action.waiting_for.len(), 1);
        assert_eq!(pending_action.waiting_for[0].client_id, "client-2");
        assert!((pending_action.waiting_for[0].download_progress - 0.4).abs() < 0.001);

        let resolved = manager
            .heartbeat(&code, "client-2", heartbeat(rev, 10.0, PartyStatus::Paused, true, 1.0))
            .unwrap();
        assert!(resolved.pending.is_none());
        assert!(resolved.playback.position >= 120.0);
        assert!(resolved.playback.paused);
    }

    #[test]
    fn next_advances_queue_and_increments_revision() {
        let manager = PartyManager::new();
        let created = start(&manager, "client-1", "Alex", media(), 0.0, true, 1.0);
        let rev = created.playback.revision;
        manager
            .heartbeat(
                &created.code,
                "client-1",
                heartbeat(rev, 0.0, PartyStatus::Paused, true, 1.0),
            )
            .unwrap();

        let snapshot = manager.command(&created.code, "client-1", PartyAction::Next).unwrap();
        assert_eq!(snapshot.playback.queue_index, 1);
        assert!(!snapshot.playback.paused);
        assert!(snapshot.playback.revision > rev);
    }

    #[test]
    fn owner_can_replace_media() {
        let manager = PartyManager::new();
        let created = start(&manager, "client-1", "Alex", media(), 0.0, true, 1.0);
        let mut next = media();
        next.title = "Episode Two".into();
        next.filename = "episode-2.mp4".into();
        let updated =
            manager.attach_media(&created.code, "client-1", next, 5.0, true, 1.0).unwrap();
        assert_eq!(updated.media.unwrap().title, "Episode Two");
        assert_eq!(updated.playback.position, 5.0);
        assert!(updated.playback.revision > created.playback.revision);
    }

    #[test]
    fn owner_can_force_and_requester_can_cancel_pending_action() {
        let manager = PartyManager::new();
        let created = start(&manager, "client-1", "Alex", media(), 0.0, true, 1.0);
        let code = created.code.clone();
        manager.join(&code, "client-2", "Sam").unwrap();
        let rev = created.playback.revision;
        manager
            .heartbeat(&code, "client-1", heartbeat(rev, 0.0, PartyStatus::Paused, true, 1.0))
            .unwrap();

        let pending =
            manager.command(&code, "client-1", PartyAction::Seek { position: 90.0 }).unwrap();
        assert!(pending.pending.is_some());
        let cancelled = manager.command(&code, "client-1", PartyAction::CancelPending).unwrap();
        assert!(cancelled.pending.is_none());

        manager.command(&code, "client-1", PartyAction::Seek { position: 90.0 }).unwrap();
        assert!(manager.command(&code, "client-2", PartyAction::ForcePending).is_err());
        let forced = manager.command(&code, "client-1", PartyAction::ForcePending).unwrap();
        assert!(forced.pending.is_none());
        assert!(forced.playback.position >= 90.0);
    }

    #[test]
    fn pending_action_expires_and_offline_members_stop_blocking() {
        let manager = PartyManager::new();
        let created = start(&manager, "client-1", "Alex", media(), 0.0, true, 1.0);
        let code = created.code.clone();
        manager.join(&code, "client-2", "Sam").unwrap();
        let rev = created.playback.revision;
        manager
            .heartbeat(&code, "client-1", heartbeat(rev, 0.0, PartyStatus::Paused, true, 1.0))
            .unwrap();
        let pending = manager.command(&code, "client-1", PartyAction::Next).unwrap();
        assert!(pending.pending.is_some());

        manager.tick_at(now_ms() + 60_000);
        let snapshot = manager.subscribe(&code, "client-1").unwrap().0;
        assert!(snapshot.pending.is_none());
        assert_eq!(snapshot.participants.len(), 1);
        assert_eq!(snapshot.playback.queue_index, 0);
    }

    #[test]
    fn play_waits_for_a_buffering_member() {
        let manager = PartyManager::new();
        let created = start(&manager, "client-1", "Alex", media(), 0.0, true, 1.0);
        let code = created.code.clone();
        let rev = created.playback.revision;
        manager.join(&code, "client-2", "Sam").unwrap();
        manager
            .heartbeat(&code, "client-1", heartbeat(rev, 0.0, PartyStatus::Paused, true, 1.0))
            .unwrap();

        let pending = manager.command(&code, "client-1", PartyAction::Play).unwrap();
        let action = pending.pending.expect("play should wait for Sam");
        assert!(!action.automatic);
        assert_eq!(action.action, PartyAction::Play);
        assert!(pending.playback.paused);
        assert_eq!(action.waiting_for.len(), 1);
        assert_eq!(action.waiting_for[0].client_id, "client-2");

        let resumed = manager
            .heartbeat(&code, "client-2", heartbeat(rev, 0.0, PartyStatus::Paused, true, 1.0))
            .unwrap();
        assert!(resumed.pending.is_none());
        assert!(!resumed.playback.paused);
    }

    #[test]
    fn playing_room_holds_for_buffer_and_auto_resumes() {
        let manager = PartyManager::new();
        let created = start(&manager, "client-1", "Alex", media(), 0.0, false, 1.0);
        let code = created.code.clone();
        let rev = created.playback.revision;
        manager.join(&code, "client-2", "Sam").unwrap();
        manager
            .heartbeat(&code, "client-1", heartbeat(rev, 0.0, PartyStatus::Playing, true, 1.0))
            .unwrap();
        manager
            .heartbeat(&code, "client-2", heartbeat(rev, 0.0, PartyStatus::Playing, true, 1.0))
            .unwrap();

        let buffering = manager
            .heartbeat(&code, "client-2", heartbeat(rev, 0.0, PartyStatus::Buffering, true, 1.0))
            .unwrap();
        assert!(!buffering.playback.paused);

        let now = now_ms();
        manager.tick_at(now + BUFFER_HOLD_GRACE_MS + 50);
        let held = manager.snapshot(&code).unwrap();
        assert!(held.playback.paused);
        let pending = held.pending.expect("hold should create automatic pending play");
        assert!(pending.automatic);
        assert_eq!(pending.action, PartyAction::Play);
        assert!(pending.waiting_for.iter().any(|waiting| waiting.client_id == "client-2"));
        let held_rev = held.playback.revision;
        let held_pos = held.playback.position;

        let still_waiting = manager
            .heartbeat(
                &code,
                "client-1",
                heartbeat(held_rev, held_pos, PartyStatus::Paused, true, 1.0),
            )
            .unwrap();
        assert!(still_waiting.pending.is_some());
        let resumed = manager
            .heartbeat(
                &code,
                "client-2",
                heartbeat(held_rev, held_pos, PartyStatus::Paused, true, 1.0),
            )
            .unwrap();
        assert!(resumed.pending.is_none());
        assert!(!resumed.playback.paused);
        assert!(resumed.playback.revision > held_rev);
    }

    #[test]
    fn owner_can_force_resume_from_buffer_hold() {
        let manager = PartyManager::new();
        let created = start(&manager, "client-1", "Alex", media(), 0.0, false, 1.0);
        let code = created.code.clone();
        let rev = created.playback.revision;
        manager.join(&code, "client-2", "Sam").unwrap();
        manager
            .heartbeat(&code, "client-1", heartbeat(rev, 0.0, PartyStatus::Playing, true, 1.0))
            .unwrap();
        manager
            .heartbeat(&code, "client-2", heartbeat(rev, 0.0, PartyStatus::Playing, true, 1.0))
            .unwrap();
        manager
            .heartbeat(&code, "client-2", heartbeat(rev, 0.0, PartyStatus::Buffering, true, 1.0))
            .unwrap();
        manager.tick_at(now_ms() + BUFFER_HOLD_GRACE_MS + 50);
        assert!(manager.snapshot(&code).unwrap().pending.is_some_and(|p| p.automatic));
        assert!(manager.command(&code, "client-2", PartyAction::ForcePending).is_err());
        let forced = manager.command(&code, "client-1", PartyAction::ForcePending).unwrap();
        assert!(forced.pending.is_none());
        assert!(!forced.playback.paused);

        // Forcing past the hold should not immediately re-pause for the same peer.
        manager.tick_at(now_ms() + BUFFER_HOLD_GRACE_MS + 50);
        let still_playing = manager.snapshot(&code).unwrap();
        assert!(still_playing.pending.is_none());
        assert!(!still_playing.playback.paused);
    }

    #[test]
    fn local_file_media_can_carry_a_torrent_fallback() {
        let manager = PartyManager::new();
        let mut input = media();
        input.source = PartyMediaSource::LocalFile {
            fingerprint: "abc123".into(),
            file_name: "episode-1.mp4".into(),
            file_size: 100,
            torrent: Some(PartyTorrentFallback {
                url: "magnet:?xt=urn:btih:test".into(),
                torrent_name: "Test Torrent".into(),
                file_index: 0,
            }),
        };
        let created = start(&manager, "client-1", "Alex", input.clone(), 0.0, true, 1.0);
        assert_eq!(created.media.unwrap().source, input.source);
    }

    #[test]
    fn rejects_bad_codes_and_invalid_actions() {
        let manager = PartyManager::new();
        assert_eq!(manager.join("NOPE", "client-1", "Alex"), Err(PartyError::InvalidCode));
        let created = start(&manager, "client-1", "Alex", media(), 0.0, true, 1.0);
        let rev = created.playback.revision;
        manager
            .heartbeat(
                &created.code,
                "client-1",
                heartbeat(rev, 0.0, PartyStatus::Paused, true, 1.0),
            )
            .unwrap();
        assert_eq!(
            manager.command(&created.code, "client-1", PartyAction::SetRate { rate: 9.0 }),
            Err(PartyError::InvalidCommand)
        );
        assert_eq!(
            manager.command(&created.code, "client-1", PartyAction::Select { queue_index: 9 }),
            Err(PartyError::InvalidCommand)
        );
    }
}
