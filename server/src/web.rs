// The server with its web app: everything of api.rs, plus the app's pages, the
// endpoints they use (under /web) and the MCP endpoint for agents (/mcp).
//
//   GET    /web/info                               limits
//   GET    /web/vaults                             like /v1/vaults
//   POST   /web/vaults            {name}
//   PATCH  /web/vaults/{id}       {name}           rename
//   GET    /web/vaults/{id}/changes                like /v1/…/changes
//   PUT    /web/vaults/{id}/files                  like /v1/…/files
//   DELETE /web/vaults/{id}/files
//   GET    /web/vaults/{id}/asset/{path}           a file as the page shows it
//   GET    /web/vaults/{id}/deleted                {files: [deleted file]}
//   POST   /web/texts             {hashes}         {texts: {hash: text | null}}
//   GET    /web/sync                               {key}: for other devices
//   GET    /web/mcp                                the agents' settings
//   PATCH  /web/mcp               {patch}
//   POST   /web/mcp/key                            a new key
//
// None of /web asks for a key: whoever can open the page may use it, so the
// server has to sit behind something that asks who's there (umbrelOS does).
// Other websites are kept out all the same: requests need a header that only
// a page of this server can send (there's no CORS here), and files are served
// so that nothing in them can act as the app.
use axum::body::Body;
use axum::extract::{Path as UrlPath, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get, patch, post, put};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncSeekExt, SeekFrom};

use crate::agents::config::{self, Config, Patch};
use crate::agents::http::{Endpoint, Host};
use crate::agents::notebook::Notebook;
use crate::agents::stored::StoredVault;
use crate::api::{self, check_path, check_vault, client_ip, ApiError, ApiResult, NewVault, Shared, JSON_LIMIT};
use crate::paths::{clean_name, path_key, valid_hash};

// The page sends this with every request (see webBackend.js).
pub const PAGE_HEADER: &str = "x-quicknote-web";
const MAX_HASHES: usize = 200;
// About as much text as one answer holds; what doesn't fit is left out, and
// asked for again. A single larger file still comes on its own, up to a limit.
const TEXTS_BYTES: i64 = 8 * 1024 * 1024;
const MAX_TEXT_BYTES: i64 = 32 * 1024 * 1024;
const MAX_DELETED: usize = 500;

struct Web {
    state: Shared,
    agents: Arc<Endpoint>,
    // Where the agents' settings are kept; held while they change.
    settings: Mutex<PathBuf>,
    // The app's files by URL path.
    pages: HashMap<String, Page>,
}

struct Page {
    file: PathBuf,
    // The same, compressed (`<name>.gz` next to it).
    gzip: Option<PathBuf>,
}

// `pages` is the built web app (vite build --mode web).
pub fn router(state: Shared, pages: &Path, data_dir: &Path) -> Result<Router, String> {
    let mut found = HashMap::new();
    collect(pages, "", &mut found).map_err(|e| format!("Can't read the web app in {}: {e}", pages.display()))?;
    if !found.contains_key("/index.html") {
        return Err(format!("There's no web app in {} (no index.html)", pages.display()));
    }
    let settings = data_dir.join(config::FILE_NAME);
    let fresh = Config { enabled: true, ..Config::default() };
    let agents = Endpoint::new(config::load_or(&settings, fresh)?, agents_host(state.clone()));
    let web = Arc::new(Web { state: state.clone(), agents, settings: Mutex::new(settings), pages: found });

    let shared = Router::new()
        .route("/web/info", get(api::info))
        .route("/web/vaults", get(api::list_vaults).post(api::create_vault))
        .route("/web/vaults/{vault}", patch(rename_vault))
        .route("/web/vaults/{vault}/changes", get(api::changes))
        .route("/web/vaults/{vault}/files", put(api::put_file).delete(api::delete_file))
        .route("/web/vaults/{vault}/deleted", get(deleted))
        .route("/web/texts", post(texts))
        .route("/web/sync", get(sync_key))
        .with_state(state.clone());
    let own = Router::new()
        .route("/web/mcp", get(agents_get).patch(agents_update))
        .route("/web/mcp/key", post(agents_new_key))
        .with_state(web.clone());
    let page_api = shared.merge(own).route_layer(middleware::from_fn(from_page));
    let assets = Router::new()
        .route("/web/vaults/{vault}/asset/{*path}", get(asset))
        .route_layer(middleware::from_fn(not_cross_site))
        .with_state(state.clone());
    let web_api = page_api
        .merge(assets)
        .layer(axum::extract::DefaultBodyLimit::max(JSON_LIMIT))
        .layer(middleware::from_fn(private));
    let rest = Router::new()
        .route("/mcp", any(agents_serve))
        .route("/mcp/{*rest}", any(agents_serve))
        .fallback(page)
        .with_state(web);
    Ok(api::with_cors(api::v1(state)).merge(web_api).merge(rest))
}

fn agents_host(state: Shared) -> Host {
    Host {
        notebooks: Box::new(move |config| {
            let vaults = state.store.list_vaults().unwrap_or_default();
            vaults
                .into_iter()
                .filter(|vault| config.exposes(&vault.id))
                .map(|vault| Box::new(StoredVault { state: state.clone(), id: vault.id, name: vault.name }) as Box<dyn Notebook>)
                .collect()
        }),
        // Writes go through the store, which tells everyone waiting.
        changed: Box::new(|_, _| {}),
        empty_folders: false,
    }
}

// ---- Who may ask ---------------------------------------------------------------------

// Only the app's own page: another site can't set this header without asking
// first (a CORS preflight), and nothing here ever says yes to that.
async fn from_page(request: Request, next: Next) -> Response {
    if !request.headers().contains_key(PAGE_HEADER) {
        return ApiError::new(StatusCode::FORBIDDEN, "not_from_page", "Only Quicknote's own page may ask this").into_response();
    }
    next.run(request).await
}

// Pictures and the like are asked for by plain tags, which can't set headers;
// a browser says itself when another site asks.
async fn not_cross_site(request: Request, next: Next) -> Response {
    if request.headers().get("sec-fetch-site").is_some_and(|site| site == "cross-site") {
        return ApiError::new(StatusCode::FORBIDDEN, "not_from_page", "Only Quicknote's own page may show this").into_response();
    }
    next.run(request).await
}

async fn private(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert("cross-origin-resource-policy", HeaderValue::from_static("same-origin"));
    headers.entry(header::CACHE_CONTROL).or_insert(HeaderValue::from_static("no-store"));
    response
}

// ---- Vaults and files ----------------------------------------------------------------

async fn rename_vault(State(state): State<Shared>, UrlPath(vault): UrlPath<String>, Json(body): Json<NewVault>) -> ApiResult<Json<Value>> {
    check_vault(&state, &vault)?;
    let name = clean_name(&body.name, 100).ok_or_else(|| ApiError::bad("A vault needs a name"))?;
    let renamed = state.store.rename_vault(&vault, &name).map_err(ApiError::internal)?;
    Ok(Json(json!(renamed)))
}

async fn deleted(State(state): State<Shared>, UrlPath(vault): UrlPath<String>) -> ApiResult<Json<Value>> {
    check_vault(&state, &vault)?;
    let files = state.store.deleted(&vault, MAX_DELETED).map_err(ApiError::internal)?;
    Ok(Json(json!({ "files": files })))
}

#[derive(Deserialize)]
struct Texts {
    hashes: Vec<String>,
}

// Many small files at once: the page reads every note when it opens a vault.
async fn texts(State(state): State<Shared>, Json(body): Json<Texts>) -> ApiResult<Json<Value>> {
    if body.hashes.len() > MAX_HASHES || !body.hashes.iter().all(|hash| valid_hash(hash)) {
        return Err(ApiError::bad("Invalid hashes"));
    }
    let read = tokio::task::spawn_blocking(move || {
        let mut out = serde_json::Map::new();
        let mut total = 0;
        for hash in body.hashes {
            let size = state.store.blob_size(&hash)?;
            let Some(size) = size.filter(|size| *size <= MAX_TEXT_BYTES) else {
                out.insert(hash, Value::Null);
                continue;
            };
            if total > 0 && total + size > TEXTS_BYTES {
                continue;
            }
            total += size.max(1);
            let bytes = state.store.blob_path(&hash).and_then(|path| std::fs::read(path).ok());
            out.insert(hash, bytes.map_or(Value::Null, |bytes| Value::String(String::from_utf8_lossy(&bytes).into_owned())));
        }
        Ok::<_, String>(out)
    });
    let texts = read.await.map_err(ApiError::internal)?.map_err(ApiError::internal)?;
    Ok(Json(json!({ "texts": texts })))
}

async fn sync_key(State(state): State<Shared>) -> Json<Value> {
    Json(json!({ "key": state.key }))
}

// ---- Files as the page shows them ----------------------------------------------------

// What the page can show, by extension. Anything else is a download.
fn media_type(path: &str) -> Option<&'static str> {
    let ext = path.rsplit_once('.').map(|(_, ext)| ext.to_ascii_lowercase())?;
    Some(match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "heic" => "image/heic",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "svg" => "image/svg+xml",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "wav" => "audio/wav",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "flac" => "audio/flac",
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "ogv" => "video/ogg",
        "pdf" => "application/pdf",
        "txt" | "md" | "markdown" | "csv" | "json" | "log" => "text/plain; charset=utf-8",
        _ => return None,
    })
}

// `bytes=a-b` (one range only) of a file this long: first and last byte.
// Err: there's nothing there. None: no range asked, or one we don't do.
fn parse_range(value: &str, size: u64) -> Option<Result<(u64, u64), ()>> {
    let (first, last) = value.strip_prefix("bytes=")?.split_once('-')?;
    let (first, last) = (first.trim(), last.trim());
    if first.is_empty() {
        let count: u64 = last.parse().ok()?;
        return Some(if count == 0 || size == 0 { Err(()) } else { Ok((size.saturating_sub(count), size - 1)) });
    }
    let first: u64 = first.parse().ok()?;
    let last: u64 = if last.is_empty() { u64::MAX } else { last.parse().ok()? };
    if last < first {
        return None;
    }
    Some(if first >= size { Err(()) } else { Ok((first, last.min(size - 1))) })
}

async fn asset(State(state): State<Shared>, UrlPath((vault, path)): UrlPath<(String, String)>, headers: HeaderMap) -> ApiResult<Response> {
    check_vault(&state, &vault)?;
    check_path(&path)?;
    let missing = || ApiError::not_found("No such file");
    let record = state.store.current(&vault, &path_key(&path)).map_err(ApiError::internal)?.filter(|r| !r.deleted).ok_or_else(missing)?;
    let hash = record.hash.clone().ok_or_else(missing)?;
    let etag = format!("\"{hash}\"");
    let kind = media_type(&record.path);
    let mut response = if headers.get(header::IF_NONE_MATCH).and_then(|v| v.to_str().ok()).is_some_and(|given| given.contains(&etag)) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        let file = state.store.blob_path(&hash).ok_or_else(missing)?;
        send_file(&file, headers.get(header::RANGE)).await.map_err(|_| missing())?
    };
    let out = response.headers_mut();
    if let Ok(value) = HeaderValue::from_str(&etag) {
        out.insert(header::ETAG, value);
    }
    // Kept by the browser, but asked about each time: the path can get other
    // content.
    out.insert(header::CACHE_CONTROL, HeaderValue::from_static("private, no-cache"));
    out.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind.unwrap_or("application/octet-stream")));
    if kind.is_none() {
        out.insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("attachment"));
    }
    // A file opened on its own (an SVG, say) can run nothing and isn't part
    // of this site. Browsers' PDF viewers don't work in a sandbox; a PDF
    // can't reach the page anyway.
    if kind != Some("application/pdf") {
        out.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src 'self'; sandbox"));
    }
    Ok(response)
}

// A file from disk, or the range asked for.
async fn send_file(path: &Path, range: Option<&HeaderValue>) -> std::io::Result<Response> {
    let mut file = tokio::fs::File::open(path).await?;
    let size = file.metadata().await?.len();
    let range = range.and_then(|value| value.to_str().ok()).and_then(|value| parse_range(value, size));
    let mut response;
    let length;
    let mut content_range = None;
    match range {
        Some(Err(())) => {
            response = StatusCode::RANGE_NOT_SATISFIABLE.into_response();
            length = 0;
            content_range = Some(format!("bytes */{size}"));
        }
        Some(Ok((first, last))) => {
            file.seek(SeekFrom::Start(first)).await?;
            length = last - first + 1;
            response = Response::new(Body::from_stream(tokio_util::io::ReaderStream::new(file.take(length))));
            *response.status_mut() = StatusCode::PARTIAL_CONTENT;
            content_range = Some(format!("bytes {first}-{last}/{size}"));
        }
        None => {
            length = size;
            response = Response::new(Body::from_stream(tokio_util::io::ReaderStream::new(file)));
        }
    }
    let headers = response.headers_mut();
    headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
    if let Some(value) = content_range.and_then(|value| HeaderValue::from_str(&value).ok()) {
        headers.insert(header::CONTENT_RANGE, value);
    }
    Ok(response)
}

// ---- The app's own files -------------------------------------------------------------

fn collect(dir: &Path, url: &str, found: &mut HashMap<String, Page>) -> std::io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let file = entry.path();
        if name.starts_with('.') || name.ends_with(".gz") {
            continue;
        }
        if entry.file_type()?.is_dir() {
            collect(&file, &format!("{url}/{name}"), found)?;
        } else {
            let gzip = Some(dir.join(format!("{name}.gz"))).filter(|gzip| gzip.is_file());
            found.insert(format!("{url}/{name}"), Page { file, gzip });
        }
    }
    Ok(())
}

fn page_type(path: &str) -> &'static str {
    match path.rsplit_once('.').map(|(_, ext)| ext) {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("ttf") => "font/ttf",
        Some("wasm") => "application/wasm",
        _ => media_type(path).unwrap_or("application/octet-stream"),
    }
}

async fn page(State(web): State<Arc<Web>>, request: Request) -> Response {
    let path = request.uri().path();
    // The app has one page.
    let path = if path == "/" { "/index.html" } else { path };
    let found = web.pages.get(path).filter(|_| matches!(*request.method(), Method::GET | Method::HEAD));
    let Some(found) = found else { return api::no_endpoint().await.into_response() };
    let accepts_gzip = request.headers().get(header::ACCEPT_ENCODING).and_then(|v| v.to_str().ok()).is_some_and(|v| v.split(',').any(|e| e.split(';').next().map(str::trim) == Some("gzip")));
    let gzip = found.gzip.as_ref().filter(|_| accepts_gzip);
    let Ok(mut response) = send_file(gzip.unwrap_or(&found.file), None).await else { return api::no_endpoint().await.into_response() };
    let headers = response.headers_mut();
    headers.remove(header::ACCEPT_RANGES);
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(page_type(path)));
    if found.gzip.is_some() {
        headers.insert(header::VARY, HeaderValue::from_static("accept-encoding"));
    }
    if gzip.is_some() {
        headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
    }
    // Files under /assets have their hash in their name; the page itself is
    // looked at each time, so an update shows at once.
    let cache = if path.starts_with("/assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("SAMEORIGIN"));
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("frame-ancestors 'self'; object-src 'none'; base-uri 'self'"));
    response
}

// ---- Agents ----------------------------------------------------------------------------

async fn agents_serve(State(web): State<Arc<Web>>, request: Request) -> Response {
    let peer = client_ip(&web.state, &request);
    web.agents.serve(peer, request).await
}

fn agents_info(web: &Web) -> Json<Value> {
    let config = web.agents.config();
    let state = if config.enabled { "running" } else { "off" };
    Json(json!({ "config": config, "status": { "state": state, "port": 0, "code": null, "message": null } }))
}

// Change the agents' settings, on disk first.
fn change_agents(web: &Web, change: impl FnOnce(&mut Config) -> Result<(), String>) -> ApiResult<()> {
    let file = web.settings.lock().unwrap_or_else(|e| e.into_inner());
    let mut config = web.agents.config();
    change(&mut config).map_err(ApiError::bad)?;
    config::save(&file, &config).map_err(ApiError::internal)?;
    web.agents.set_config(config);
    Ok(())
}

async fn agents_get(State(web): State<Arc<Web>>) -> Json<Value> {
    agents_info(&web)
}

async fn agents_update(State(web): State<Arc<Web>>, Json(patch): Json<Patch>) -> ApiResult<Json<Value>> {
    // The address is this server's own.
    let patch = Patch { port: None, public_url: None, ..patch };
    change_agents(&web, |config| config.apply(patch))?;
    Ok(agents_info(&web))
}

async fn agents_new_key(State(web): State<Arc<Web>>) -> ApiResult<Json<Value>> {
    change_agents(&web, |config| {
        config.key = config::new_key()?;
        Ok(())
    })?;
    Ok(agents_info(&web))
}

#[cfg(test)]
mod tests;
