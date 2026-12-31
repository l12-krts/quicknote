// The MCP server in the app: it listens on 127.0.0.1 only (a tunnel, like
// Tailscale Funnel or cloudflared, on this machine is how it's reached from
// elsewhere) and serves the vaults' folders. The protocol, the access rules
// and the tools are shared with the sync server (quicknote_sync::agents).
use super::store::VaultDir;
use crate::vault::Vault;
use axum::response::Response;
use hyper::body::Incoming;
use hyper_util::rt::{TokioIo, TokioTimer};
use quicknote_sync::agents::config::Config;
use quicknote_sync::agents::http::{self, ChangedFn, Endpoint};
use quicknote_sync::agents::notebook::Notebook;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{watch, Semaphore};
use tokio::task::JoinHandle;

const HEADER_TIMEOUT: Duration = Duration::from_secs(10);
const CONNECTION_LIFETIME: Duration = Duration::from_secs(10 * 60);
const MAX_CONNECTIONS: usize = 128;

// What the server needs from the app: the vaults (read on every request, so
// added or removed vaults show at once) and a way to tell it what changed.
pub struct Host {
    pub vaults: Box<dyn Fn() -> Vec<Vault> + Send + Sync>,
    pub changed: Box<ChangedFn>,
}

pub struct Running {
    pub port: u16,
    shutdown: watch::Sender<bool>,
    task: JoinHandle<()>,
}

impl Running {
    // Stop listening and drop open connections; the port is free when this returns.
    pub async fn stop(self) {
        let _ = self.shutdown.send(true);
        let _ = tokio::time::timeout(Duration::from_secs(5), self.task).await;
    }
}

// Listen on 127.0.0.1:`config.port` (0 picks a free port). Must run inside the
// tokio runtime. Binding errors come back at once (a port in use).
pub fn start(config: Config, host: Host) -> std::io::Result<Running> {
    let listener = std::net::TcpListener::bind(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), config.port))?;
    listener.set_nonblocking(true)?;
    let port = listener.local_addr()?.port();
    let listener = tokio::net::TcpListener::from_std(listener)?;
    let Host { vaults, changed } = host;
    let endpoint = Endpoint::new(config, http::Host { notebooks: Box::new(move |config| open_vaults(vaults(), config)), changed, empty_folders: true });
    let (shutdown, mut stopped) = watch::channel(false);
    let connections = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    let task = tokio::spawn(async move {
        loop {
            let (stream, peer) = tokio::select! {
                _ = stopped.changed() => break,
                accepted = listener.accept() => match accepted {
                    Ok(pair) => pair,
                    // Out of file handles and the like: wait a moment.
                    Err(_) => {
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        continue;
                    }
                },
            };
            // Too many open connections: this one is turned away.
            let Ok(permit) = connections.clone().try_acquire_owned() else { continue };
            let endpoint = endpoint.clone();
            let mut stopped = stopped.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let service = hyper::service::service_fn(move |request: hyper::Request<Incoming>| {
                    let endpoint = endpoint.clone();
                    async move { Ok::<Response, std::convert::Infallible>(endpoint.serve(peer.ip(), request.map(axum::body::Body::new)).await) }
                });
                let mut http = hyper::server::conn::http1::Builder::new();
                http.timer(TokioTimer::new()).header_read_timeout(HEADER_TIMEOUT).max_buf_size(64 * 1024);
                let connection = http.serve_connection(TokioIo::new(stream), service);
                tokio::select! {
                    _ = connection => {}
                    _ = stopped.changed() => {}
                    _ = tokio::time::sleep(CONNECTION_LIFETIME) => {}
                }
            });
        }
    });
    Ok(Running { port, shutdown, task })
}

// The vaults agents may see: shared in the settings, and with their folder
// there. A vault that isn't shared but sits in a folder of one that is stays
// out of reach too.
fn open_vaults(all: Vec<Vault>, config: &Config) -> Vec<Box<dyn Notebook>> {
    let real = |vault: &Vault| std::fs::canonicalize(&vault.path).ok();
    let hidden: Vec<PathBuf> = all.iter().filter(|vault| !config.exposes(&vault.id)).filter_map(real).collect();
    all.iter()
        .filter(|vault| config.exposes(&vault.id))
        .filter_map(|vault| {
            let root = real(vault).filter(|root| root.is_dir())?;
            let unshared = hidden
                .iter()
                .filter_map(|other| other.strip_prefix(&root).ok())
                .filter(|inside| inside.components().next().is_some())
                .map(|inside| inside.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/").to_lowercase())
                .collect();
            let dir = VaultDir { id: vault.id.clone(), name: vault.name.clone(), root: PathBuf::from(&vault.path), unshared };
            Some(Box::new(dir) as Box<dyn Notebook>)
        })
        .collect()
}
