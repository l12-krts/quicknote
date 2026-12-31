// The HTTP API (all under /v1, JSON unless it's file content):
//
//   GET    /v1/health                          no key needed: is this a sync server?
//   GET    /v1/info                            limits
//   GET    /v1/vaults                          [vault]
//   POST   /v1/vaults        {name}            vault
//   GET    /v1/vaults/{id}/changes?since=N&epoch=E&wait=S   {seq, epoch, more, reset, common, changes: [record]}
//   PUT    /v1/vaults/{id}/files?path=&base=&hash=[&reuse=1][&from=&fromBase=]   body: the file
//                                              → record (with `moved`, the tombstone at `from`) | 409 {current}
//   DELETE /v1/vaults/{id}/files?path=&base=   → tombstone record | 409 {current}
//   GET    /v1/vaults/{id}/versions?path=&since=N   {versions: [{rev, hash, device, updated}]}
//   GET    /v1/blobs/{hash}                    file content
//
// Writes carry `base`, the rev of the record the client last saw for that
// path (0 for none): anything else is refused with 409 and the current
// record, so a client never overwrites a change it hasn't seen. A rename is
// one write (`from`, the old path, at rev `fromBase`): both paths change or
// neither does.
//
// Every request but /v1/health needs `Authorization: Bearer <key>`. CORS
// allows any origin without credentials (the key is a header, never a
// cookie), so the app's webview and a browser can call it.
use axum::body::Body;
use axum::extract::{Path as UrlPath, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, put};
use axum::{Json, Router};
use http_body_util::BodyExt;
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::sync::watch;

use crate::auth::{keys_match, FailureLimiter};
use crate::paths::{clean_name, path_key, valid_device, valid_hash, valid_id, validate_path};
use crate::store::{random_hex, Change, Outcome, Source, Store};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
// The longest a changes request may wait for something to happen.
pub const MAX_WAIT_SECS: u64 = 25;
const PAGE_SIZE: usize = 500;
const MAX_VERSIONS: usize = 1000;
// An upload that sends nothing for this long is dropped.
const BODY_IDLE: Duration = Duration::from_secs(60);
pub(crate) const JSON_LIMIT: usize = 16 * 1024;
const MAX_VAULTS: usize = 1000;

pub struct AppState {
    pub store: Store,
    pub key: String,
    pub max_file_size: u64,
    pub retention_days: u64,
    pub trust_proxy: bool,
    // Every client comes from one address (behind a gateway that doesn't pass
    // on theirs): one of them guessing keys mustn't lock out the others.
    pub shared_address: bool,
    pub limiter: FailureLimiter,
    // Per vault: its latest seq, for changes requests waiting on it.
    watchers: Mutex<HashMap<String, watch::Sender<i64>>>,
}

impl AppState {
    pub fn new(store: Store, key: String, max_file_size: u64, retention_days: u64, trust_proxy: bool) -> AppState {
        AppState { store, key, max_file_size, retention_days, trust_proxy, shared_address: false, limiter: FailureLimiter::default(), watchers: Mutex::new(HashMap::new()) }
    }

    fn watcher(&self, vault: &str) -> watch::Receiver<i64> {
        let mut watchers = self.watchers.lock().unwrap_or_else(|p| p.into_inner());
        watchers.entry(vault.to_string()).or_insert_with(|| watch::channel(0).0).subscribe()
    }

    pub fn notify(&self, vault: &str, seq: i64) {
        let watchers = self.watchers.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(sender) = watchers.get(vault) {
            sender.send_replace(seq);
        }
    }
}

pub(crate) type Shared = Arc<AppState>;

// The address a request came from, set by the connection loop.
#[derive(Clone, Copy)]
pub struct Peer(pub SocketAddr);

// ---- Errors ------------------------------------------------------------------------

pub struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
    extra: Option<serde_json::Value>,
}

impl ApiError {
    pub(crate) fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> ApiError {
        ApiError { status, code, message: message.into(), extra: None }
    }
    pub(crate) fn bad(message: impl Into<String>) -> ApiError {
        ApiError::new(StatusCode::BAD_REQUEST, "bad_request", message)
    }
    pub(crate) fn not_found(message: impl Into<String>) -> ApiError {
        ApiError::new(StatusCode::NOT_FOUND, "not_found", message)
    }
    pub(crate) fn internal(error: impl std::fmt::Display) -> ApiError {
        // Details go to the server's log, never to the client.
        eprintln!("[quicknote-sync] internal error: {error}");
        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", "Internal server error")
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut body = json!({ "error": self.code, "message": self.message });
        if let (Some(extra), Some(map)) = (self.extra, body.as_object_mut()) {
            if let Some(fields) = extra.as_object() {
                for (key, value) in fields {
                    map.insert(key.clone(), value.clone());
                }
            }
        }
        (self.status, Json(body)).into_response()
    }
}

pub(crate) type ApiResult<T> = Result<T, ApiError>;

fn conflict(current: Option<crate::store::Record>) -> ApiError {
    ApiError { status: StatusCode::CONFLICT, code: "conflict", message: "The file changed on the server".into(), extra: Some(json!({ "current": current })) }
}

// ---- Router ------------------------------------------------------------------------

pub fn router(state: Shared) -> Router {
    with_cors(v1(state).fallback(no_endpoint))
}

pub(crate) async fn no_endpoint() -> ApiError {
    ApiError::not_found("No such endpoint")
}

pub(crate) fn with_cors(router: Router) -> Router {
    router.layer(middleware::from_fn(cors))
}

// The /v1 endpoints on their own (web.rs has more around them).
pub(crate) fn v1(state: Shared) -> Router {
    let protected = Router::new()
        .route("/v1/info", get(info))
        .route("/v1/vaults", get(list_vaults).post(create_vault))
        .route("/v1/vaults/{vault}/changes", get(changes))
        .route("/v1/vaults/{vault}/files", put(put_file).delete(delete_file))
        .route("/v1/vaults/{vault}/versions", get(versions))
        .route("/v1/blobs/{hash}", get(get_blob))
        .route_layer(middleware::from_fn_with_state(state.clone(), require_key));
    Router::new()
        .route("/v1/health", get(health))
        .merge(protected)
        .layer(axum::extract::DefaultBodyLimit::max(JSON_LIMIT))
        .with_state(state)
}

// Any origin, no credentials: the key travels in a header the page sets.
async fn cors(request: Request, next: Next) -> Response {
    let preflight = request.method() == Method::OPTIONS;
    let private_network = request.headers().get("access-control-request-private-network").is_some();
    let mut response = if preflight { StatusCode::NO_CONTENT.into_response() } else { next.run(request).await };
    let headers = response.headers_mut();
    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if preflight {
        headers.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("GET, POST, PUT, DELETE, OPTIONS"));
        headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("authorization, content-type"));
        headers.insert(header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("600"));
        if private_network {
            headers.insert("access-control-allow-private-network", HeaderValue::from_static("true"));
        }
    }
    response
}

// The client's address for rate limiting. Behind a tunnel (tailscale funnel,
// cloudflared) every request comes from the tunnel on this machine, so a
// loopback peer's forwarding header is believed (or any peer's, with
// --trust-proxy): the right-most entry, the one the proxy added.
pub(crate) fn client_ip(state: &AppState, request: &Request) -> IpAddr {
    let peer = request.extensions().get::<Peer>().map(|p| p.0.ip()).unwrap_or(IpAddr::V4(Ipv4Addr::UNSPECIFIED));
    if peer.is_loopback() || state.trust_proxy {
        let headers = request.headers();
        let forwarded = headers
            .get("cf-connecting-ip")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse().ok())
            .or_else(|| {
                headers
                    .get("x-forwarded-for")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.rsplit(',').next())
                    .and_then(|v| v.trim().parse().ok())
            });
        if let Some(ip) = forwarded {
            return ip;
        }
    }
    peer
}

async fn require_key(State(state): State<Shared>, request: Request, next: Next) -> Response {
    let ip = client_ip(&state, &request);
    let given = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or("");
    let right = !given.is_empty() && keys_match(given.trim(), &state.key);
    if let Some(wait) = state.limiter.blocked(ip).filter(|_| !(right && state.shared_address)) {
        let mut response = ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited", "Too many failed attempts; try again later").into_response();
        if let Ok(value) = HeaderValue::from_str(&wait.to_string()) {
            response.headers_mut().insert(header::RETRY_AFTER, value);
        }
        return response;
    }
    if !right {
        state.limiter.fail(ip);
        let mut response = ApiError::new(StatusCode::UNAUTHORIZED, "unauthorized", "Wrong or missing access key").into_response();
        response.headers_mut().insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
        return response;
    }
    if !state.shared_address {
        state.limiter.succeed(ip);
    }
    next.run(request).await
}

// ---- Handlers ----------------------------------------------------------------------

async fn health() -> Json<serde_json::Value> {
    Json(json!({ "service": "quicknote-sync", "api": 1 }))
}

pub(crate) async fn info(State(state): State<Shared>) -> Json<serde_json::Value> {
    Json(json!({
        "service": "quicknote-sync",
        "api": 1,
        "version": VERSION,
        "maxFileSize": state.max_file_size,
        "retentionDays": state.retention_days,
        "maxWait": MAX_WAIT_SECS
    }))
}

pub(crate) async fn list_vaults(State(state): State<Shared>) -> ApiResult<Json<serde_json::Value>> {
    let vaults = state.store.list_vaults().map_err(ApiError::internal)?;
    Ok(Json(json!({ "vaults": vaults })))
}

#[derive(Deserialize)]
pub(crate) struct NewVault {
    pub(crate) name: String,
}

pub(crate) async fn create_vault(State(state): State<Shared>, Json(body): Json<NewVault>) -> ApiResult<Response> {
    let name = clean_name(&body.name, 100).ok_or_else(|| ApiError::bad("A vault needs a name"))?;
    if state.store.list_vaults().map_err(ApiError::internal)?.len() >= MAX_VAULTS {
        return Err(ApiError::bad("Too many vaults"));
    }
    let vault = state.store.create_vault(&name).map_err(ApiError::internal)?;
    Ok((StatusCode::CREATED, Json(json!(vault))).into_response())
}

pub(crate) fn check_vault(state: &AppState, vault: &str) -> ApiResult<()> {
    if !valid_id(vault) || state.store.vault(vault).map_err(ApiError::internal)?.is_none() {
        return Err(ApiError::not_found("No such vault"));
    }
    Ok(())
}

#[derive(Deserialize)]
pub(crate) struct ChangesQuery {
    since: Option<i64>,
    epoch: Option<String>,
    wait: Option<u64>,
}

pub(crate) async fn changes(State(state): State<Shared>, UrlPath(vault): UrlPath<String>, Query(query): Query<ChangesQuery>) -> ApiResult<Json<serde_json::Value>> {
    check_vault(&state, &vault)?;
    let since = query.since.unwrap_or(0).max(0);
    let epoch = query.epoch.as_deref();
    let wait = query.wait.unwrap_or(0).min(MAX_WAIT_SECS);
    // Subscribe before looking, so a change between the look and the wait
    // still wakes this request.
    let mut watcher = state.watcher(&vault);
    let mut page = state.store.changes(&vault, since, epoch, PAGE_SIZE).map_err(ApiError::internal)?;
    if page.changes.is_empty() && !page.reset && wait > 0 {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(wait);
        loop {
            // Looked at once more when the wait runs out, too.
            let woken = matches!(tokio::time::timeout_at(deadline, watcher.changed()).await, Ok(Ok(())));
            page = state.store.changes(&vault, since, epoch, PAGE_SIZE).map_err(ApiError::internal)?;
            if !woken || !page.changes.is_empty() || page.reset {
                break;
            }
        }
    }
    Ok(Json(json!(page)))
}

#[derive(Deserialize)]
struct VersionsQuery {
    path: String,
    since: Option<i64>,
}

async fn versions(State(state): State<Shared>, UrlPath(vault): UrlPath<String>, Query(query): Query<VersionsQuery>) -> ApiResult<Json<serde_json::Value>> {
    check_vault(&state, &vault)?;
    check_path(&query.path)?;
    let versions = state
        .store
        .versions(&vault, &path_key(&query.path), query.since.unwrap_or(0).max(0), MAX_VERSIONS)
        .map_err(ApiError::internal)?;
    Ok(Json(json!({ "versions": versions })))
}

#[derive(Deserialize)]
pub(crate) struct FileQuery {
    path: String,
    base: i64,
    hash: Option<String>,
    mtime: Option<i64>,
    device: Option<String>,
    name: Option<String>,
    reuse: Option<u8>,
    from: Option<String>,
    #[serde(rename = "fromBase")]
    from_base: Option<i64>,
}

struct Checked {
    key: String,
    device: String,
    device_name: String,
}

pub(crate) fn check_path(path: &str) -> ApiResult<()> {
    validate_path(path).map_err(|reason| ApiError::new(StatusCode::BAD_REQUEST, "invalid_path", format!("Invalid path: {reason}")))
}

fn check_file_query(query: &FileQuery) -> ApiResult<Checked> {
    check_path(&query.path)?;
    if query.base < 0 {
        return Err(ApiError::bad("Invalid base"));
    }
    let device = query.device.clone().unwrap_or_else(|| "unknown".to_string());
    if !valid_device(&device) {
        return Err(ApiError::bad("Invalid device id"));
    }
    let device_name = query.name.as_deref().and_then(|n| clean_name(n, 64)).unwrap_or_else(|| "Unknown device".to_string());
    Ok(Checked { key: path_key(&query.path), device, device_name })
}

pub(crate) async fn put_file(State(state): State<Shared>, UrlPath(vault): UrlPath<String>, Query(query): Query<FileQuery>, headers: HeaderMap, body: Body) -> ApiResult<Json<serde_json::Value>> {
    check_vault(&state, &vault)?;
    let checked = check_file_query(&query)?;
    let hash = query.hash.clone().filter(|h| valid_hash(h)).ok_or_else(|| ApiError::bad("Invalid hash"))?;
    let change = Change {
        vault: &vault,
        path: &query.path,
        key: &checked.key,
        base: query.base,
        device: &checked.device,
        device_name: &checked.device_name,
        mtime: query.mtime.unwrap_or(0).max(0),
    };
    let from_key = match &query.from {
        None => None,
        Some(from) => {
            check_path(from)?;
            let key = path_key(from);
            if key == checked.key {
                return Err(ApiError::bad("A file can't be renamed to itself"));
            }
            Some(key)
        }
    };
    let from = from_key.as_deref().map(|key| Source { key, base: query.from_base.unwrap_or(0) });
    // Refused early when the base is already stale: no upload for nothing.
    let current = state.store.current(&vault, &checked.key).map_err(ApiError::internal)?;
    if current.as_ref().map(|r| r.rev).unwrap_or(0) != query.base {
        return Err(conflict(current));
    }
    let outcome = if query.reuse == Some(1) {
        let size = state.store.blob_size(&hash).map_err(ApiError::internal)?.ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "missing_blob", "Upload the content"))?;
        state.store.put(&change, &hash, size, None, from.as_ref()).map_err(ApiError::internal)?
    } else {
        let declared = headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok());
        if declared.is_some_and(|n| n > state.max_file_size) {
            return Err(too_large(state.max_file_size));
        }
        let staged = state.store.tmp_dir().join(random_hex(16));
        let result = receive(&state, body, &staged, &hash).await;
        let size = match result {
            Ok(size) => size,
            Err(error) => {
                let _ = tokio::fs::remove_file(&staged).await;
                return Err(error);
            }
        };
        let outcome = state.store.put(&change, &hash, size as i64, Some(&staged), from.as_ref());
        let _ = std::fs::remove_file(&staged);
        outcome.map_err(ApiError::internal)?
    };
    match outcome {
        Outcome::Written(record) => {
            state.notify(&vault, record.rev);
            Ok(Json(json!(record)))
        }
        Outcome::Moved(record, tombstone) => {
            state.notify(&vault, tombstone.rev);
            let mut body = json!(record);
            body["moved"] = json!(tombstone);
            Ok(Json(body))
        }
        Outcome::Conflict(current) => Err(conflict(current)),
    }
}

fn too_large(max: u64) -> ApiError {
    ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "too_large", format!("Files over {} MiB aren't synced", max / (1024 * 1024)))
}

// Stream the request body into `staged`, hashing as it comes: no more than
// the size limit, no long silences, and it must hash to what was declared.
async fn receive(state: &AppState, mut body: Body, staged: &std::path::Path, hash: &str) -> ApiResult<u64> {
    let mut file = tokio::fs::File::create(staged).await.map_err(ApiError::internal)?;
    let mut hasher = Sha256::new();
    let mut size: u64 = 0;
    loop {
        let frame = match tokio::time::timeout(BODY_IDLE, body.frame()).await {
            Err(_) => return Err(ApiError::new(StatusCode::REQUEST_TIMEOUT, "timeout", "The upload stalled")),
            Ok(None) => break,
            Ok(Some(Err(_))) => return Err(ApiError::bad("The upload was interrupted")),
            Ok(Some(Ok(frame))) => frame,
        };
        let Ok(data) = frame.into_data() else { continue };
        size += data.len() as u64;
        if size > state.max_file_size {
            return Err(too_large(state.max_file_size));
        }
        hasher.update(&data);
        file.write_all(&data).await.map_err(ApiError::internal)?;
    }
    file.sync_all().await.map_err(ApiError::internal)?;
    drop(file);
    let actual: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if actual != hash {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "hash_mismatch", "The content doesn't match its hash"));
    }
    Ok(size)
}

pub(crate) async fn delete_file(State(state): State<Shared>, UrlPath(vault): UrlPath<String>, Query(query): Query<FileQuery>) -> ApiResult<Json<serde_json::Value>> {
    check_vault(&state, &vault)?;
    let checked = check_file_query(&query)?;
    let change = Change {
        vault: &vault,
        path: &query.path,
        key: &checked.key,
        base: query.base,
        device: &checked.device,
        device_name: &checked.device_name,
        mtime: query.mtime.unwrap_or(0).max(0),
    };
    match state.store.delete(&change).map_err(ApiError::internal)? {
        Outcome::Written(record) | Outcome::Moved(record, _) => {
            state.notify(&vault, record.rev);
            Ok(Json(json!(record)))
        }
        Outcome::Conflict(current) => Err(conflict(current)),
    }
}

async fn get_blob(State(state): State<Shared>, UrlPath(hash): UrlPath<String>) -> ApiResult<Response> {
    if !valid_hash(&hash) {
        return Err(ApiError::bad("Invalid hash"));
    }
    let size = state.store.blob_size(&hash).map_err(ApiError::internal)?.ok_or_else(|| ApiError::not_found("No such content"))?;
    let path = state.store.blob_path(&hash).ok_or_else(|| ApiError::bad("Invalid hash"))?;
    let file = tokio::fs::File::open(&path).await.map_err(|_| ApiError::not_found("No such content"))?;
    let stream = tokio_util::io::ReaderStream::new(file);
    let mut response = Response::new(Body::from_stream(stream));
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/octet-stream"));
    headers.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("attachment"));
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'none'; sandbox"));
    if let Ok(value) = HeaderValue::from_str(&size.to_string()) {
        headers.insert(header::CONTENT_LENGTH, value);
    }
    Ok(response)
}
