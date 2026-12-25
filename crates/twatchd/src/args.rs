//! CLI argument parsing and help output.

use std::net::{IpAddr, Ipv4Addr};
use std::path::PathBuf;

use anyhow::{Context, Result};

use twatch_server::config::DEFAULT_PORT;

pub(crate) struct Args {
    pub(crate) bind: IpAddr,
    pub(crate) port: u16,
    pub(crate) open: bool,
    pub(crate) allow_remote: bool,
    pub(crate) token: Option<String>,
    pub(crate) web_dir: Option<PathBuf>,
}

impl Default for Args {
    fn default() -> Self {
        Self {
            bind: IpAddr::V4(Ipv4Addr::LOCALHOST),
            port: DEFAULT_PORT,
            open: false,
            allow_remote: false,
            token: None,
            web_dir: None,
        }
    }
}

pub(crate) fn parse_args() -> Result<Args> {
    let mut args = Args::default();
    let mut iter = std::env::args().skip(1);
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--bind" => {
                let value = iter.next().context("--bind needs an IP address")?;
                args.bind =
                    value.parse().with_context(|| format!("Invalid --bind value: {value}"))?;
            }
            "--port" => {
                let value = iter.next().context("--port needs a number")?;
                args.port =
                    value.parse().with_context(|| format!("Invalid --port value: {value}"))?;
            }
            "--open" => args.open = true,
            "--allow-remote" => args.allow_remote = true,
            "--token" => args.token = Some(iter.next().context("--token needs a value")?),
            "--web-dir" => {
                args.web_dir = Some(PathBuf::from(iter.next().context("--web-dir needs a path")?));
            }
            "-h" | "--help" => {
                print_help();
                std::process::exit(0);
            }
            other => anyhow::bail!("Unknown argument: {other}. Try --help."),
        }
    }
    Ok(args)
}

fn print_help() {
    println!(
        "twatchd — Rust gateway for the twatch web UI\n\n\
         Usage: twatchd [options]\n\n\
         Options:\n\
           --bind <ip>        Bind address (default: 127.0.0.1)\n\
           --port <port>      HTTP port (default: {DEFAULT_PORT})\n\
           --open             Open the browser after starting\n\
           --allow-remote     Allow non-loopback Host headers (requires the token)\n\
           --token <token>    Override the persisted auth token\n\
           --web-dir <path>   Serve the SPA from this directory\n\
           -h, --help         Show this help\n\n\
         The daemon prints the URL to open.  The web UI is served by Rust; no\n\
         Node process is needed at runtime."
    );
}
