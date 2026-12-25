//! Concrete twatch adapters.
//!
//! `librqbit`, JSON history storage, HTTP search, and the streaming file reader
//! live here.  The core crate knows only the ports.

pub mod books;
pub mod covers;
pub mod embedded_subtitles;
pub mod keyed_lock;
pub mod library;
pub mod media;
pub mod module;
pub mod party_client;
pub mod persistence;
pub mod platform;
pub mod plugin;
pub mod service;
pub mod session;
pub mod stream;
pub mod thumbnails;
pub mod transcode;
pub mod tunnel;
