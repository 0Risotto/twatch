//! Tracing setup for the daemon.

use tracing_subscriber::EnvFilter;

pub(crate) fn init() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| {
                EnvFilter::new("twatchd=info,twatch_server=info,twatch_core=info")
            }),
        )
        .with_target(false)
        .init();
}
