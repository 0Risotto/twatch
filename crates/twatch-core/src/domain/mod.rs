//! Pure domain layer — entities, value objects, and service ports.
//!
//! No I/O, no tokio, no UI dependencies.  Concrete adapters live in
//! [`crate::service`]; presentation lives in [`crate::ui`].

pub mod catalog;
pub mod common;
pub mod history;
pub mod playback;
pub mod plugin;
pub mod search;
pub mod torrent;
