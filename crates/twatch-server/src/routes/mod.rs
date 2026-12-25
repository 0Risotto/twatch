//! REST API routes.

mod books;
mod continue_watching;
mod covers;
mod downloads;
mod dto;
mod embedded_subtitles;
mod history;
mod library;
pub(crate) mod local_catalog;
mod party;
pub(crate) mod paths;
mod playback;
mod plugins;
mod session;
mod settings;
mod transcode;
mod tunnel;

pub use books::*;
pub use continue_watching::continue_watching;
pub use covers::covers;
pub use downloads::*;
pub use dto::*;
pub use embedded_subtitles::*;
pub use history::*;
pub use library::*;
pub use party::*;
pub use playback::{playback, plugin_ui};
pub use plugins::*;
pub use session::*;
pub use settings::*;
pub use transcode::*;
pub use tunnel::*;

use axum::Json;

pub async fn health() -> Json<Health> {
    Json(Health { ok: true, version: env!("CARGO_PKG_VERSION") })
}
