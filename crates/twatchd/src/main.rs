//! twatch daemon: the Rust gateway behind the web UI.
//!
//! Owns the librqbit session, the JSON history store, the local library, and
//! the axum server.  The browser is a thin client.

mod args;
mod instance;
mod logging;
mod token;
mod wiring;

use std::net::SocketAddr;

use anyhow::{Context, Result};
use tokio::net::TcpListener;

use twatch_core::config::paths;

#[tokio::main]
async fn main() {
    if let Err(error) = run().await {
        eprintln!("twatchd: {error:#}");
        std::process::exit(1);
    }
}

async fn run() -> Result<()> {
    let args = args::parse_args()?;

    logging::init();

    let config = twatch_engine::persistence::load_config();
    for dir in [&config.config_dir, &config.session_path, &config.download_dir] {
        std::fs::create_dir_all(dir)
            .with_context(|| format!("Failed to create directory {}", dir.display()))?;
    }

    // Discord-style single-instance behavior: the lock belong to the daemon,
    // not to a network port.  A second launch opens the running instance.
    let _lock = match instance::acquire_lock(&config.config_dir, args.open)? {
        Some(lock) => lock,
        None => return Ok(()),
    };

    let bind = SocketAddr::new(args.bind, args.port);
    let allow_remote = args.allow_remote || !args.bind.is_loopback();
    let listener = match TcpListener::bind(bind).await {
        Ok(listener) => listener,
        Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {
            // This also handles an older daemon that predates the lock file.
            instance::open_running_instance(&format!("http://{bind}"), args.open);
            return Ok(());
        }
        Err(error) => return Err(error).with_context(|| format!("Failed to bind {bind}")),
    };
    let local_addr = listener.local_addr()?;
    let url = format!("http://{local_addr}");
    instance::write_running_url(&config.config_dir, &url)?;

    let (gateway, stream) = wiring::build_gateway(&config, local_addr.port()).await?;

    let token = match args.token {
        Some(token) => token,
        None => token::load_or_create_token(&config.config_dir)?,
    };

    println!("twatchd listening on {url}");
    if allow_remote {
        println!("Remote access is enabled. Token: {token}");
    }
    println!("Open the URL above. Press Ctrl+C to stop.");

    if args.open
        && let Err(error) = open::that(&url)
    {
        tracing::warn!("Could not open the browser: {error}");
    }

    let server_config = wiring::server_config(local_addr, args.web_dir, token, allow_remote);

    let result = wiring::serve(listener, gateway, stream, &config, server_config).await;
    let _ = std::fs::remove_file(paths::running_url_file(&config.config_dir));
    result
}
