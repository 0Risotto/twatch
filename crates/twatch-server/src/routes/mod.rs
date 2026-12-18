//! REST API routes.

mod books;
mod covers;
mod downloads;
mod dto;
mod embedded_subtitles;
mod history;
mod library;
mod local_catalog;
mod playback;
mod plugins;
mod search;
mod session;
mod settings;
mod transcode;

pub use books::*;
pub use covers::covers;
pub use downloads::*;
pub use dto::*;
pub use embedded_subtitles::*;
pub use history::*;
pub use library::*;
pub use playback::{playback, plugin_ui};
pub use plugins::*;
pub use search::*;
pub use session::*;
pub use settings::*;
pub use transcode::*;

use axum::Json;

pub async fn health() -> Json<Health> {
    Json(Health { ok: true, version: env!("CARGO_PKG_VERSION") })
}
