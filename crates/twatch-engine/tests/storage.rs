#![allow(clippy::unwrap_used)]

use std::sync::Mutex;
use twatch_core::domain::history::display_name;
use twatch_core::domain::history::ports::HistoryPort;
use twatch_engine::service::storage::{RealStorage, StorageState};

fn test_storage(tmp: &std::path::Path, file: &str) -> RealStorage {
    let state = StorageState::new(tmp.to_path_buf(), file).unwrap();
    RealStorage { state: Mutex::new(state) }
}

#[test]
fn add_and_list_entries() {
    let tmp = std::env::temp_dir().join("twatch_test_storage_add");
    let _ = std::fs::remove_dir_all(&tmp);
    let s = test_storage(&tmp, "add.json");

    s.add_entry("magnet:?xt=urn:btih:abc", "Test Torrent");
    let history = s.history();
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].url, "magnet:?xt=urn:btih:abc");
    assert_eq!(history[0].torrent_name, "Test Torrent");

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn duplicate_url_moves_to_front() {
    let tmp = std::env::temp_dir().join("twatch_test_storage_dup");
    let _ = std::fs::remove_dir_all(&tmp);
    let s = test_storage(&tmp, "dup.json");

    s.add_entry("magnet:a", "First");
    s.add_entry("magnet:b", "Second");
    s.add_entry("magnet:a", "First Again");
    let history = s.history();
    assert_eq!(history.len(), 2);
    assert_eq!(history[1].url, "magnet:a");

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn magnet_variants_share_a_history_entry() {
    const HASH: &str = "0123456789abcdef0123456789abcdef01234567";
    let tmp = std::env::temp_dir().join("twatch_test_storage_magnet");
    let _ = std::fs::remove_dir_all(&tmp);
    let s = test_storage(&tmp, "magnet.json");

    s.add_entry(&format!("magnet:?xt=urn:btih:{HASH}&tr=one"), "First");
    s.add_entry(&format!("magnet:?xt=urn:btih:{}&tr=two", HASH.to_uppercase()), "Second");
    let history = s.history();
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].torrent_name, "Second");
    assert!(history[0].url.contains("tr=two"));

    s.set_progress(&format!("magnet:?xt=urn:btih:{HASH}&tr=one"), "file.mkv", 12.0, 100.0);
    assert_eq!(s.history()[0].progress["file.mkv"].position, 12.0);

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn rename_persists() {
    let tmp = std::env::temp_dir().join("twatch_test_storage_rename");
    let _ = std::fs::remove_dir_all(&tmp);
    let s = test_storage(&tmp, "rename.json");

    s.add_entry("magnet:a", "Original");
    s.rename_entry(0, "Custom Name").unwrap();
    let history = s.history();
    assert_eq!(display_name(&history[0]), "Custom Name");

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn mark_deleted_prunes_entries_once_no_files_remain() {
    let tmp = std::env::temp_dir().join("twatch_test_storage_mark_deleted");
    let _ = std::fs::remove_dir_all(&tmp);
    let s = test_storage(&tmp, "deleted.json");

    s.add_entry("magnet:a", "A");
    s.mark_downloaded("magnet:a", "one.mkv");
    s.mark_watched("magnet:a", "one.mkv");
    s.mark_deleted("magnet:a", "one.mkv");
    assert!(s.history().is_empty());

    s.add_entry("magnet:b", "B");
    s.mark_downloaded("magnet:b", "one.mkv");
    s.mark_downloaded("magnet:b", "two.mkv");
    s.mark_deleted("magnet:b", "one.mkv");
    assert_eq!(s.history().len(), 1);
    assert_eq!(s.history()[0].downloaded_files, vec!["two.mkv".to_string()]);

    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn remove_entry_shrinks_list() {
    let tmp = std::env::temp_dir().join("twatch_test_storage_remove");
    let _ = std::fs::remove_dir_all(&tmp);
    let s = test_storage(&tmp, "remove.json");

    s.add_entry("magnet:a", "A");
    s.add_entry("magnet:b", "B");
    s.remove_entry(0).unwrap();
    assert_eq!(s.history().len(), 1);
    assert_eq!(s.history()[0].url, "magnet:b");

    let _ = std::fs::remove_dir_all(&tmp);
}
