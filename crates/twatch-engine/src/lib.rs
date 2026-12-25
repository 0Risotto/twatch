//! Concrete twatch adapters.
//!
//! `librqbit`, JSON history storage, HTTP search, and the streaming file reader
//! live here.  The core crate knows only the ports.

pub mod covers;
pub mod module;
pub mod plugin;
pub mod service;
pub mod session;
pub mod stream;
