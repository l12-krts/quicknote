// The MCP endpoint: JSON-RPC 2.0 over HTTP POST to `/mcp` (MCP's "Streamable
// HTTP" transport, answered with plain JSON, no event streams or sessions).
// Whoever listens (the desktop app, the sync server) hands requests over.
//
// Every request, in order: known path → no Origin → access key (without it:
// lockouts and their own rate limit) → rate limit → POST → headers → body
// size → JSON-RPC. Nothing about a request (its key, its notes) is logged.
use super::config::Config;
use super::guard::{self, Bearer, Limiter};
use super::notebook::Notebook;
use super::tools::{self, CallError, Context};
use axum::body::to_bytes;
use axum::extract::Request;
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{json, Value};
use std::net::IpAddr;
use std::sync::{Arc, RwLock};
use std::time::Duration;

pub const PROTOCOL_VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26"];
// Assumed when a client doesn't say (the transport spec's rule).
const DEFAULT_HEADER_VERSION: &str = "2025-03-26";
const MAX_BODY: usize = 4 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

const INSTRUCTIONS: &str = "Quicknote is a notes app. Its vaults are folders of Markdown notes: a note's file name is its title, its folder is its folder, and notes link to each other with [[Title]] or [[Folder/Title]] wiki links. Start with list_vaults, then list_folder or search_notes to find notes and read_note to read one. To change a note prefer edit_note (exact find and replace) over update_note, and pass the version from read_note so you never overwrite the user's own edits. Renames and moves through move_note / move_folder keep links working. Deletes go to the trash and can be undone by the user. The app shows every change at once.";

// What the endpoint needs from the app around it.
pub struct Host {
    // The vaults agents may see with these settings, opened for each request
    // (so added or removed vaults show at once).
    pub notebooks: Box<OpenFn>,
    // Told what changed: vault id, and the paths.
    pub changed: Box<ChangedFn>,
    // Folders can exist without a note in them (see Context).
    pub empty_folders: bool,
}

pub type OpenFn = dyn Fn(&Config) -> Vec<Box<dyn Notebook>> + Send + Sync;
pub type ChangedFn = dyn Fn(&str, &[String]) + Send + Sync;

pub struct Endpoint {
    config: RwLock<Config>,
    host: Host,
    limiter: Limiter,
    // Writes run one at a time (moves rewrite links in other notes).
    writes: Arc<tokio::sync::Mutex<()>>,
}

impl Endpoint {
    pub fn new(config: Config, host: Host) -> Arc<Endpoint> {
        Arc::new(Endpoint { config: RwLock::new(config), host, limiter: Limiter::default(), writes: Arc::default() })
    }

    pub fn config(&self) -> Config {
        self.config.read().unwrap_or_else(|e| e.into_inner()).clone()
    }

    // New settings, from the next request on.
    pub fn set_config(&self, config: Config) {
        *self.config.write().unwrap_or_else(|e| e.into_inner()) = config;
    }

    // A request from `peer`.
    pub async fn serve(self: &Arc<Self>, peer: IpAddr, request: Request) -> Response {
        let response = match tokio::time::timeout(REQUEST_TIMEOUT, handle(self, peer, request)).await {
            Ok(response) => response,
            Err(_) => plain(StatusCode::SERVICE_UNAVAILABLE, "The request took too long"),
        };
        harden(response)
    }
}

// ---- HTTP ------------------------------------------------------------------------------

fn plain(status: StatusCode, message: &'static str) -> Response {
    (status, message).into_response()
}

fn harden(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    response
}

// The key given in the path, `/mcp/<key>`, when that's allowed.
enum Route<'a> {
    Endpoint(Option<&'a str>),
    Unknown,
}

fn route<'a>(path: &'a str, key_in_path: bool) -> Route<'a> {
    match path.strip_prefix("/mcp") {
        Some("" | "/") => Route::Endpoint(None),
        Some(rest) if key_in_path => match rest.strip_prefix('/').map(|key| key.trim_end_matches('/')) {
            Some(key) if !key.is_empty() && !key.contains('/') => Route::Endpoint(Some(key)),
            _ => Route::Unknown,
        },
        _ => Route::Unknown,
    }
}

fn header_has(headers: &HeaderMap, name: header::HeaderName, wanted: &[&str]) -> bool {
    headers.get_all(name).iter().any(|value| {
        value
            .to_str()
            .map(|text| text.split(',').any(|part| {
                let media = part.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
                wanted.contains(&media.as_str())
            }))
            .unwrap_or(false)
    })
}

fn too_many(wait: Duration) -> Response {
    let mut response = plain(StatusCode::TOO_MANY_REQUESTS, "Too many requests");
    let seconds = wait.as_secs().max(1).to_string();
    if let Ok(value) = HeaderValue::from_str(&seconds) {
        response.headers_mut().insert(header::RETRY_AFTER, value);
    }
    response
}

// A request turned away before its key was checked, or for a wrong one: the
// connection closes with the answer, so strangers can't keep the few
// connections there are open and idle.
fn turned_away(mut response: Response) -> Response {
    response.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("close"));
    response
}

async fn handle(shared: &Arc<Endpoint>, peer: IpAddr, request: Request) -> Response {
    let path = request.uri().path().to_string();
    let config = shared.config();
    let route = if config.enabled { route(&path, config.key_in_path) } else { Route::Unknown };
    let Route::Endpoint(path_key) = route else {
        return turned_away(plain(StatusCode::NOT_FOUND, "Not found"));
    };
    let headers = request.headers();
    if !guard::origin_allowed(headers) {
        return turned_away(plain(StatusCode::FORBIDDEN, "Requests from web pages aren't accepted"));
    }
    // The key first: whatever strangers send (and whoever they claim to be),
    // requests with the key are limited only among themselves.
    let key = &config.key;
    let by_path = path_key.is_some_and(|given| guard::keys_match(given.as_bytes(), key));
    let by_header = match guard::bearer(headers) {
        Bearer::Token(token) => guard::keys_match(token, key),
        Bearer::Missing | Bearer::Malformed => false,
    };
    if !(by_path || by_header) {
        if let Err(wait) = shared.limiter.refuse(&guard::client_id(peer, headers)) {
            return turned_away(too_many(wait));
        }
        let mut response = plain(StatusCode::UNAUTHORIZED, "A valid access key is required");
        response.headers_mut().insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer realm=\"quicknote\""));
        return turned_away(response);
    }
    if let Err(wait) = shared.limiter.admit() {
        return too_many(wait);
    }

    if request.method() != Method::POST {
        let mut response = plain(StatusCode::METHOD_NOT_ALLOWED, "Only POST is supported");
        response.headers_mut().insert(header::ALLOW, HeaderValue::from_static("POST"));
        return response;
    }
    let version = match headers.get("mcp-protocol-version").map(|v| v.to_str()) {
        None => DEFAULT_HEADER_VERSION.to_string(),
        Some(Ok(v)) if PROTOCOL_VERSIONS.contains(&v.trim()) => v.trim().to_string(),
        Some(_) => return plain(StatusCode::BAD_REQUEST, "Unsupported MCP-Protocol-Version"),
    };
    if !header_has(headers, header::CONTENT_TYPE, &["application/json"]) {
        return plain(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Send application/json");
    }
    if headers.contains_key(header::ACCEPT) && !header_has(headers, header::ACCEPT, &["application/json", "application/*", "*/*"]) {
        return plain(StatusCode::NOT_ACCEPTABLE, "The response is application/json");
    }
    let too_big = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<usize>().ok())
        .is_some_and(|length| length > MAX_BODY);
    if too_big {
        return plain(StatusCode::PAYLOAD_TOO_LARGE, "The request is too large");
    }
    let Ok(body) = to_bytes(request.into_body(), MAX_BODY).await else {
        return plain(StatusCode::PAYLOAD_TOO_LARGE, "The request is too large");
    };
    let message: Value = match serde_json::from_slice(&body) {
        Ok(value) => value,
        Err(_) => return json_response(StatusCode::BAD_REQUEST, rpc_error(Value::Null, -32700, "Parse error")),
    };

    let reply = match message {
        Value::Array(batch) => {
            // Batches were part of 2025-03-26 only.
            if version.as_str() > "2025-03-26" {
                Some(rpc_error(Value::Null, -32600, "Batches aren't supported in this protocol version"))
            } else if batch.is_empty() {
                Some(rpc_error(Value::Null, -32600, "Empty batch"))
            } else {
                let mut replies = Vec::new();
                for item in batch {
                    if is_initialize(&item) {
                        replies.push(rpc_error(item.get("id").cloned().unwrap_or(Value::Null), -32600, "initialize can't be batched"));
                    } else if let Some(reply) = dispatch(shared, item).await {
                        replies.push(reply);
                    }
                }
                (!replies.is_empty()).then_some(Value::Array(replies))
            }
        }
        single => dispatch(shared, single).await,
    };
    match reply {
        Some(reply) => json_response(StatusCode::OK, reply),
        // Only notifications or responses: accepted, nothing to say.
        None => StatusCode::ACCEPTED.into_response(),
    }
}

fn json_response(status: StatusCode, value: Value) -> Response {
    let mut response = (status, value.to_string()).into_response();
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
    response
}

// ---- JSON-RPC --------------------------------------------------------------------------

fn rpc_error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn rpc_result(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

fn is_initialize(message: &Value) -> bool {
    message.get("method").and_then(Value::as_str) == Some("initialize")
}

fn context(shared: &Endpoint) -> Context {
    let config = shared.config();
    Context { vaults: (shared.host.notebooks)(&config), read_only: config.read_only, empty_folders: shared.host.empty_folders }
}

// One message: a request gets a reply; a notification or a response doesn't.
async fn dispatch(shared: &Arc<Endpoint>, message: Value) -> Option<Value> {
    let Value::Object(object) = &message else {
        return Some(rpc_error(Value::Null, -32600, "Invalid request"));
    };
    let id = object.get("id").cloned();
    if object.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return Some(rpc_error(id.unwrap_or(Value::Null), -32600, "Invalid request"));
    }
    let Some(method) = object.get("method").and_then(Value::as_str) else {
        // A response from the client (we never ask it anything): ignored.
        return if object.contains_key("result") || object.contains_key("error") {
            None
        } else {
            Some(rpc_error(id.unwrap_or(Value::Null), -32600, "Invalid request"))
        };
    };
    let id = id?; // none: a notification
    if !(id.is_string() || id.is_i64() || id.is_u64()) {
        return Some(rpc_error(Value::Null, -32600, "Invalid request id"));
    }
    let params = object.get("params").cloned().unwrap_or(Value::Null);
    Some(match request(shared, method, params).await {
        Ok(result) => rpc_result(id, result),
        Err((code, message)) => rpc_error(id, code, &message),
    })
}

async fn request(shared: &Arc<Endpoint>, method: &str, params: Value) -> Result<Value, (i64, String)> {
    match method {
        "initialize" => {
            let asked = params.get("protocolVersion").and_then(Value::as_str).unwrap_or("");
            let version = PROTOCOL_VERSIONS.iter().find(|v| **v == asked).unwrap_or(&PROTOCOL_VERSIONS[0]);
            Ok(json!({
                "protocolVersion": version,
                "capabilities": { "tools": { "listChanged": false }, "resources": { "listChanged": false } },
                "serverInfo": { "name": "quicknote", "title": "Quicknote", "version": env!("CARGO_PKG_VERSION") },
                "instructions": INSTRUCTIONS
            }))
        }
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": tools::definitions(shared.config().read_only, shared.host.empty_folders) })),
        "tools/call" => call_tool(shared, params).await,
        "resources/list" => {
            let cursor = params.get("cursor").and_then(Value::as_str).map(str::to_string);
            blocking(shared, move |ctx| tools::list_resources(&ctx, cursor.as_deref()).map_err(|e| (-32602, e))).await
        }
        "resources/templates/list" => Ok(tools::resource_templates()),
        "resources/read" => {
            let uri = params.get("uri").and_then(Value::as_str).ok_or((-32602, "Give the resource's uri".to_string()))?.to_string();
            blocking(shared, move |ctx| {
                tools::read_resource(&ctx, &uri).ok_or((tools::RESOURCE_NOT_FOUND, "Resource not found".to_string()))
            })
            .await
        }
        _ => Err((-32601, format!("Method not found: {method}"))),
    }
}

// File work, off the async threads.
async fn blocking<F>(shared: &Arc<Endpoint>, work: F) -> Result<Value, (i64, String)>
where
    F: FnOnce(Context) -> Result<Value, (i64, String)> + Send + 'static,
{
    let shared = shared.clone();
    tokio::task::spawn_blocking(move || work(context(&shared)))
        .await
        .unwrap_or_else(|_| Err((-32603, "Internal error".to_string())))
}

async fn call_tool(shared: &Arc<Endpoint>, params: Value) -> Result<Value, (i64, String)> {
    let name = params.get("name").and_then(Value::as_str).ok_or((-32602, "Give the tool's name".to_string()))?.to_string();
    let args = params.get("arguments").cloned().unwrap_or(Value::Null);
    // Held until the work is done, even if this request times out meanwhile.
    let lock = if tools::is_write(&name) { Some(shared.writes.clone().lock_owned().await) } else { None };
    let host = shared.clone();
    let outcome = tokio::task::spawn_blocking(move || {
        let outcome = tools::call(&context(&host), &name, args, crate::store::now_ms() as u64);
        drop(lock);
        outcome
    })
    .await
    .map_err(|_| (-32603, "Internal error".to_string()))?;
    match outcome {
        Ok(outcome) => {
            for (vault, paths) in &outcome.changed {
                (shared.host.changed)(vault, paths);
            }
            Ok(outcome.result)
        }
        Err(CallError::UnknownTool(name)) => Err((-32602, format!("Unknown tool: {name}"))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes() {
        assert!(matches!(route("/mcp", false), Route::Endpoint(None)));
        assert!(matches!(route("/mcp/", false), Route::Endpoint(None)));
        // The key in the path only when that's turned on.
        assert!(matches!(route("/mcp/qnk_abc", false), Route::Unknown));
        assert!(matches!(route("/mcp/qnk_abc", true), Route::Endpoint(Some("qnk_abc"))));
        assert!(matches!(route("/mcp/a/b", true), Route::Unknown));
        assert!(matches!(route("/mcpx", true), Route::Unknown));
        assert!(matches!(route("/", false), Route::Unknown));
        assert!(matches!(route("/.well-known/oauth-protected-resource", false), Route::Unknown));
    }
}
