//! Pure domain layer — entities, value objects, and service ports.
//!
//! No HTTP or UI dependencies.  Concrete adapters live in `twatch-engine`;
//! use-case orchestration lives in [`crate::gateway`].

pub mod catalog;
pub mod common;
pub mod history;
pub mod media;
pub mod playback;
pub mod plugin;
pub mod torrent;
