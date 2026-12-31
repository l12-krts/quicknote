// Quicknote's sync server: keeps vaults (folders of notes) in step across
// devices. Runs on its own (`quicknote-sync-server`, see main.rs) or inside
// the desktop app ("Host a sync server on this device").
//
//   let server = Server::bind(config).await?;
//   server.run(shutdown_future).await;
//
// See api.rs for the protocol, store.rs for how data is kept and paths.rs for
// what a client may send. With `Config::web` the same server also has the web
// app and an MCP endpoint for agents (web.rs, agents/).
pub mod agents;
pub mod api;
pub mod auth;
pub mod paths;
pub mod store;
pub mod web;

use hyper::server::conn::http1;
use hyper_util::rt::{TokioIo, TokioTimer};
use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use tower::ServiceExt;

pub use auth::{generate_key, key_path, load_or_create_key, MIN_KEY_LENGTH};

pub const DEFAULT_PORT: u16 = 8787;
pub const DEFAULT_MAX_FILE_MB: u64 = 100;
pub const DEFAULT_RETENTION_DAYS: u64 = 60;
const MAX_CONNECTIONS: usize = 256;
// A client must send its request headers within this time.
const HEADER_TIMEOUT: Duration = Duration::from_secs(30);
const GC_EVERY: Duration = Duration::from_secs(60 * 60);
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Clone, Debug)]
pub struct Config {
    pub data_dir: PathBuf,
    pub bind: IpAddr,
    pub port: u16,
    pub key: String,
    pub max_file_size: u64,
    pub retention_days: u64,
    // Believe X-Forwarded-For / CF-Connecting-IP from any peer (behind a
    // reverse proxy on another machine). Loopback peers are always believed.
    pub trust_proxy: bool,
    // The built web app's folder: serve it, and the agents' endpoint. The web
    // app asks for no key, so the server must then sit behind a login.
    pub web: Option<PathBuf>,
}

impl Config {
    pub fn new(data_dir: PathBuf, key: String) -> Config {
        Config {
            data_dir,
            bind: IpAddr::V4(Ipv4Addr::LOCALHOST),
            port: DEFAULT_PORT,
            key,
            max_file_size: DEFAULT_MAX_FILE_MB * 1024 * 1024,
            retention_days: DEFAULT_RETENTION_DAYS,
            trust_proxy: false,
            web: None,
        }
    }
}

pub struct Server {
    listener: TcpListener,
    state: Arc<api::AppState>,
    app: axum::Router,
}

// Why a server couldn't start.
#[derive(Debug)]
pub enum StartError {
    // The key is too short.
    Key(String),
    // The data folder can't be used.
    Data(String),
    // The address can't be listened on (in use, not allowed, …).
    Listen(std::io::Error),
}

impl std::fmt::Display for StartError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StartError::Key(message) | StartError::Data(message) => write!(f, "{message}"),
            StartError::Listen(error) => write!(f, "Can't listen there: {error}"),
        }
    }
}

impl Server {
    pub async fn bind(config: Config) -> Result<Server, StartError> {
        if config.key.len() < MIN_KEY_LENGTH {
            return Err(StartError::Key(format!("The access key must be at least {MIN_KEY_LENGTH} characters")));
        }
        let store = store::Store::open(&config.data_dir).map_err(|e| StartError::Data(format!("Can't open the data folder: {e}")))?;
        let listener = TcpListener::bind((config.bind, config.port)).await.map_err(StartError::Listen)?;
        let mut state = api::AppState::new(store, config.key, config.max_file_size, config.retention_days, config.trust_proxy);
        state.shared_address = config.web.is_some();
        let state = Arc::new(state);
        let app = match &config.web {
            Some(files) => web::router(state.clone(), files, &config.data_dir).map_err(StartError::Data)?,
            None => api::router(state.clone()),
        };
        Ok(Server { listener, state, app })
    }

    pub fn local_addr(&self) -> std::io::Result<SocketAddr> {
        self.listener.local_addr()
    }

    // Serve until `shutdown` completes. Requests in flight are dropped then,
    // and every connection closed: hosted inside the app, a kept-alive one
    // would otherwise go on using a server that was turned off (each write is
    // a single SQLite transaction, so nothing is half done).
    pub async fn run(self, shutdown: impl Future<Output = ()>) {
        let Server { listener, state, app } = self;
        let gc = tokio::spawn(collect_garbage(state.clone()));
        let slots = Arc::new(Semaphore::new(MAX_CONNECTIONS));
        let mut connections = JoinSet::new();
        tokio::pin!(shutdown);
        loop {
            // Forget the connections that ended.
            while connections.try_join_next().is_some() {}
            let permit = tokio::select! {
                _ = &mut shutdown => break,
                permit = slots.clone().acquire_owned() => match permit { Ok(p) => p, Err(_) => break },
            };
            let (stream, peer) = tokio::select! {
                _ = &mut shutdown => break,
                accepted = listener.accept() => match accepted {
                    Ok(pair) => pair,
                    Err(_) => {
                        // Out of file descriptors and the like: let it pass.
                        tokio::time::sleep(Duration::from_millis(100)).await;
                        continue;
                    }
                },
            };
            let app = app.clone();
            connections.spawn(async move {
                let _permit = permit;
                let service = hyper::service::service_fn(move |mut request: hyper::Request<hyper::body::Incoming>| {
                    request.extensions_mut().insert(api::Peer(peer));
                    app.clone().oneshot(request.map(axum::body::Body::new))
                });
                let _ = http1::Builder::new()
                    .timer(TokioTimer::new())
                    .header_read_timeout(HEADER_TIMEOUT)
                    .serve_connection(TokioIo::new(stream), service)
                    .await;
            });
        }
        gc.abort();
        connections.shutdown().await;
    }
}

async fn collect_garbage(state: Arc<api::AppState>) {
    tokio::time::sleep(Duration::from_secs(60)).await;
    loop {
        let before = store::now_ms() - state.retention_days as i64 * DAY_MS;
        if let Err(error) = state.store.collect_garbage(before) {
            eprintln!("[quicknote-sync] cleaning up old versions failed: {error}");
        }
        tokio::time::sleep(GC_EVERY).await;
    }
}

#[cfg(test)]
mod tests;
