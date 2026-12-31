// The HTTP API end to end: requests through the router (and, for long-polls
// and limits, through a real socket).
use super::*;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;
use sha2::{Digest, Sha256};

const KEY: &str = "test-key-0123456789";

fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

struct Harness {
    _dir: tempfile::TempDir,
    app: axum::Router,
}

fn harness_with(max_file_size: u64) -> Harness {
    let dir = tempfile::tempdir().unwrap();
    let store = store::Store::open(dir.path()).unwrap();
    let state = Arc::new(api::AppState::new(store, KEY.to_string(), max_file_size, 60, false));
    Harness { _dir: dir, app: api::router(state) }
}

fn harness() -> Harness {
    harness_with(1024 * 1024)
}

impl Harness {
    async fn call(&self, method: &str, uri: &str, key: Option<&str>, body: Body) -> (StatusCode, Value, axum::http::HeaderMap) {
        let mut request = Request::builder().method(method).uri(uri);
        if let Some(key) = key {
            request = request.header("authorization", format!("Bearer {key}"));
        }
        let response = self.app.clone().oneshot(request.body(body).unwrap()).await.unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let value = serde_json::from_slice(&bytes).unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned()));
        (status, value, headers)
    }

    async fn get(&self, uri: &str) -> (StatusCode, Value) {
        let (status, value, _) = self.call("GET", uri, Some(KEY), Body::empty()).await;
        (status, value)
    }

    async fn vault(&self) -> String {
        let request = Request::post("/v1/vaults")
            .header("authorization", format!("Bearer {KEY}"))
            .header("content-type", "application/json")
            .body(Body::from(r#"{"name":"Notes"}"#))
            .unwrap();
        let response = self.app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::CREATED);
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let value: Value = serde_json::from_slice(&bytes).unwrap();
        value["id"].as_str().unwrap().to_string()
    }

    async fn put(&self, vault: &str, path: &str, base: i64, bytes: &[u8]) -> (StatusCode, Value) {
        let uri = format!("/v1/vaults/{vault}/files?path={}&base={base}&hash={}&device=dev-a&name=Laptop", encode(path), hash(bytes));
        let (status, value, _) = self.call("PUT", &uri, Some(KEY), Body::from(bytes.to_vec())).await;
        (status, value)
    }
}

fn encode(text: &str) -> String {
    text.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

#[tokio::test]
async fn health_needs_no_key_but_everything_else_does() {
    let h = harness();
    let (status, body, _) = h.call("GET", "/v1/health", None, Body::empty()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["service"], "quicknote-sync");
    for (method, uri) in [("GET", "/v1/info"), ("GET", "/v1/vaults"), ("POST", "/v1/vaults"), ("GET", "/v1/blobs/00")] {
        let (status, _, headers) = h.call(method, uri, None, Body::empty()).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{method} {uri}");
        assert!(headers.contains_key("www-authenticate"));
    }
    let (status, _, _) = h.call("GET", "/v1/vaults", Some("wrong-key-0123456789"), Body::empty()).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, body) = h.get("/v1/info").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["maxFileSize"], 1024 * 1024);
}

#[tokio::test]
async fn repeated_wrong_keys_are_locked_out() {
    let h = harness();
    for _ in 0..10 {
        let (status, _, _) = h.call("GET", "/v1/vaults", Some("nope-nope-nope-nope"), Body::empty()).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }
    let (status, _, headers) = h.call("GET", "/v1/vaults", Some("nope-nope-nope-nope"), Body::empty()).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert!(headers.contains_key("retry-after"));
    // Even the right key waits out the lockout from that address.
    let (status, _, _) = h.call("GET", "/v1/vaults", Some(KEY), Body::empty()).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn cors_allows_any_origin_without_credentials() {
    let h = harness();
    let request = Request::builder()
        .method("OPTIONS")
        .uri("/v1/vaults")
        .header("origin", "tauri://localhost")
        .header("access-control-request-method", "PUT")
        .header("access-control-request-headers", "authorization")
        .body(Body::empty())
        .unwrap();
    let response = h.app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    let headers = response.headers();
    assert_eq!(headers["access-control-allow-origin"], "*");
    assert!(headers["access-control-allow-headers"].to_str().unwrap().contains("authorization"));
    assert!(!headers.contains_key("access-control-allow-credentials"));
    let (_, _, headers) = h.call("GET", "/v1/health", None, Body::empty()).await;
    assert_eq!(headers["access-control-allow-origin"], "*");
}

#[tokio::test]
async fn vaults_are_created_and_listed() {
    let h = harness();
    let id = h.vault().await;
    let (_, body) = h.get("/v1/vaults").await;
    assert_eq!(body["vaults"][0]["id"], id.as_str());
    assert_eq!(body["vaults"][0]["name"], "Notes");
    // Names are cleaned, and needed.
    let request = Request::post("/v1/vaults")
        .header("authorization", format!("Bearer {KEY}"))
        .header("content-type", "application/json")
        .body(Body::from(r#"{"name":" \u0001 "}"#))
        .unwrap();
    assert_eq!(h.app.clone().oneshot(request).await.unwrap().status(), StatusCode::BAD_REQUEST);
    // Unknown and malformed vault ids.
    assert_eq!(h.get(&format!("/v1/vaults/{}/changes", "0".repeat(32))).await.0, StatusCode::NOT_FOUND);
    assert_eq!(h.get("/v1/vaults/..%2F..%2Fetc/changes").await.0, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn files_are_written_with_optimistic_concurrency() {
    let h = harness();
    let v = h.vault().await;
    let (status, first) = h.put(&v, "Notes/Plan.md", 0, b"hello").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(first["rev"], 1);
    assert_eq!(first["deviceName"], "Laptop");
    // The content is there by hash.
    let (status, body, headers) = h.call("GET", &format!("/v1/blobs/{}", hash(b"hello")), Some(KEY), Body::empty()).await;
    assert_eq!((status, body.as_str()), (StatusCode::OK, Some("hello")));
    assert_eq!(headers["content-type"], "application/octet-stream");
    // A second writer that hasn't seen rev 1 is refused, and told about it.
    let (status, body) = h.put(&v, "notes/plan.md", 0, b"other").await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["current"]["rev"], 1);
    assert_eq!(body["current"]["path"], "Notes/Plan.md");
    // With the right base it goes through.
    let (status, second) = h.put(&v, "Notes/Plan.md", 1, b"hello again").await;
    assert_eq!((status, second["rev"].as_i64()), (StatusCode::OK, Some(2)));
    // Delete: also against the current rev.
    let uri = format!("/v1/vaults/{v}/files?path=Notes%2FPlan.md&base=1&device=dev-b");
    assert_eq!(h.call("DELETE", &uri, Some(KEY), Body::empty()).await.0, StatusCode::CONFLICT);
    let uri = format!("/v1/vaults/{v}/files?path=Notes%2FPlan.md&base=2&device=dev-b");
    let (status, tomb, _) = h.call("DELETE", &uri, Some(KEY), Body::empty()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((tomb["deleted"].as_bool(), tomb["rev"].as_i64()), (Some(true), Some(3)));
    // The feed has the latest of each.
    let (_, feed) = h.get(&format!("/v1/vaults/{v}/changes?since=0")).await;
    assert_eq!(feed["seq"], 3);
    assert_eq!(feed["changes"].as_array().unwrap().len(), 1);
    // The replaced versions stay fetchable (merge bases).
    assert_eq!(h.call("GET", &format!("/v1/blobs/{}", hash(b"hello")), Some(KEY), Body::empty()).await.0, StatusCode::OK);
}

#[tokio::test]
async fn bad_input_is_refused() {
    let h = harness();
    let v = h.vault().await;
    for path in ["../escape.md", "/abs.md", "C:%5Cwin.md", ".trash/x.md", "a%00b.md", "a//b.md", "CON.md", "%5C%5Cserver%5Cshare"] {
        let uri = format!("/v1/vaults/{v}/files?path={path}&base=0&hash={}", hash(b"x"));
        let (status, body, _) = h.call("PUT", &uri, Some(KEY), Body::from("x")).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{path}");
        assert_eq!(body["error"], "invalid_path", "{path}");
    }
    // Content that doesn't match its hash.
    let uri = format!("/v1/vaults/{v}/files?path=a.md&base=0&hash={}", hash(b"declared"));
    let (status, body, _) = h.call("PUT", &uri, Some(KEY), Body::from("actual")).await;
    assert_eq!((status, body["error"].as_str()), (StatusCode::BAD_REQUEST, Some("hash_mismatch")));
    // Malformed hashes, devices, bases.
    let uri = format!("/v1/vaults/{v}/files?path=a.md&base=0&hash=../../x");
    assert_eq!(h.call("PUT", &uri, Some(KEY), Body::from("x")).await.0, StatusCode::BAD_REQUEST);
    let uri = format!("/v1/vaults/{v}/files?path=a.md&base=0&hash={}&device=a%20b", hash(b"x"));
    assert_eq!(h.call("PUT", &uri, Some(KEY), Body::from("x")).await.0, StatusCode::BAD_REQUEST);
    let uri = format!("/v1/vaults/{v}/files?path=a.md&base=-1&hash={}", hash(b"x"));
    assert_eq!(h.call("PUT", &uri, Some(KEY), Body::from("x")).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(h.get("/v1/blobs/..%2F..%2Findex.sqlite3").await.0, StatusCode::BAD_REQUEST);
    assert_eq!(h.get(&format!("/v1/blobs/{}", "a".repeat(64))).await.0, StatusCode::NOT_FOUND);
    // Nothing was written.
    let (_, feed) = h.get(&format!("/v1/vaults/{v}/changes?since=0")).await;
    assert_eq!(feed["changes"].as_array().unwrap().len(), 0);
}

#[tokio::test]
async fn files_over_the_limit_are_refused() {
    let h = harness_with(1000);
    let v = h.vault().await;
    let big = vec![7u8; 1001];
    let (status, body) = h.put(&v, "big.bin", 0, &big).await;
    assert_eq!((status, body["error"].as_str()), (StatusCode::PAYLOAD_TOO_LARGE, Some("too_large")));
    // Without a Content-Length (streamed), it's cut off while reading.
    let chunks: Vec<Result<axum::body::Bytes, std::io::Error>> = (0..11).map(|_| Ok(axum::body::Bytes::from(vec![1u8; 100]))).collect();
    let body = Body::from_stream(futures_util::stream::iter(chunks));
    let uri = format!("/v1/vaults/{v}/files?path=big.bin&base=0&hash={}", hash(&[1u8; 1100]));
    assert_eq!(h.call("PUT", &uri, Some(KEY), body).await.0, StatusCode::PAYLOAD_TOO_LARGE);
    let (status, _) = h.put(&v, "ok.bin", 0, &[7u8; 1000]).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn large_files_stream_through() {
    // Far past the JSON body limit, under the file limit.
    let h = harness_with(8 * 1024 * 1024);
    let v = h.vault().await;
    let big: Vec<u8> = (0..3 * 1024 * 1024).map(|i| (i % 251) as u8).collect();
    let (status, record) = h.put(&v, "video.bin", 0, &big).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(record["size"], big.len());
    let request = Request::get(format!("/v1/blobs/{}", hash(&big))).header("authorization", format!("Bearer {KEY}")).body(Body::empty()).unwrap();
    let response = h.app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.into_body().collect().await.unwrap().to_bytes().as_ref(), big.as_slice());
}

#[tokio::test]
async fn existing_content_can_be_reused_without_uploading() {
    let h = harness();
    let v = h.vault().await;
    h.put(&v, "a.png", 0, b"picture").await;
    let uri = format!("/v1/vaults/{v}/files?path=b.png&base=0&hash={}&reuse=1", hash(b"picture"));
    let (status, body, _) = h.call("PUT", &uri, Some(KEY), Body::empty()).await;
    assert_eq!((status, body["size"].as_i64()), (StatusCode::OK, Some(7)));
    let uri = format!("/v1/vaults/{v}/files?path=c.png&base=0&hash={}&reuse=1", hash(b"never uploaded"));
    let (status, body, _) = h.call("PUT", &uri, Some(KEY), Body::empty()).await;
    assert_eq!((status, body["error"].as_str()), (StatusCode::NOT_FOUND, Some("missing_blob")));
}

#[tokio::test]
async fn changes_wait_for_something_to_happen() {
    let h = harness();
    let v = h.vault().await;
    let app = h.app.clone();
    let uri = format!("/v1/vaults/{v}/changes?since=0&wait=10");
    let started = std::time::Instant::now();
    let waiting = tokio::spawn(async move {
        let request = Request::get(uri).header("authorization", format!("Bearer {KEY}")).body(Body::empty()).unwrap();
        let response = app.oneshot(request).await.unwrap();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice::<Value>(&bytes).unwrap()
    });
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!waiting.is_finished());
    h.put(&v, "new.md", 0, b"news").await;
    let body = waiting.await.unwrap();
    assert_eq!(body["changes"][0]["path"], "new.md");
    assert!(started.elapsed() < Duration::from_secs(5));
    // With nothing new, it returns empty after the wait.
    let started = std::time::Instant::now();
    let (_, body) = h.get(&format!("/v1/vaults/{v}/changes?since=1&wait=1")).await;
    assert!(body["changes"].as_array().unwrap().is_empty());
    assert!(started.elapsed() >= Duration::from_millis(900));
    // Something already there comes back at once.
    let started = std::time::Instant::now();
    let (_, body) = h.get(&format!("/v1/vaults/{v}/changes?since=0&wait=20")).await;
    assert_eq!(body["changes"].as_array().unwrap().len(), 1);
    assert!(started.elapsed() < Duration::from_secs(1));
}

#[tokio::test]
async fn serves_over_a_socket_and_stops_on_shutdown() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = Config::new(dir.path().to_path_buf(), KEY.to_string());
    config.port = 0;
    let server = Server::bind(config).await.unwrap();
    let address = server.local_addr().unwrap();
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let running = tokio::spawn(server.run(async {
        let _ = stopped.await;
    }));
    let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    stream.write_all(b"GET /v1/health HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n").await.unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).await.unwrap();
    assert!(response.starts_with("HTTP/1.1 200"));
    assert!(response.contains("quicknote-sync"));
    stop.send(()).unwrap();
    tokio::time::timeout(Duration::from_secs(5), running).await.unwrap().unwrap();
}

#[tokio::test]
async fn refuses_short_keys() {
    let dir = tempfile::tempdir().unwrap();
    let config = Config::new(dir.path().to_path_buf(), "short".to_string());
    assert!(Server::bind(config).await.is_err());
}

#[tokio::test]
async fn a_rename_moves_the_record_in_one_write() {
    let h = harness();
    let vault = h.vault().await;
    h.put(&vault, "Old.md", 0, b"text").await;
    let uri = |path: &str, from: &str, base: i64| format!("/v1/vaults/{vault}/files?path={path}&base=0&hash={}&reuse=1&from={from}&fromBase={base}", hash(b"text"));
    let (status, body, _) = h.call("PUT", &uri("New.md", "Old.md", 7), Some(KEY), Body::empty()).await;
    assert_eq!((status, body["current"]["path"].as_str()), (StatusCode::CONFLICT, Some("Old.md")));
    assert_eq!(h.call("PUT", &uri("New.md", "..%2Fx.md", 1), Some(KEY), Body::empty()).await.0, StatusCode::BAD_REQUEST);
    assert_eq!(h.call("PUT", &uri("old.md", "Old.md", 1), Some(KEY), Body::empty()).await.0, StatusCode::BAD_REQUEST);
    let (status, body, _) = h.call("PUT", &uri("New.md", "Old.md", 1), Some(KEY), Body::empty()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((body["path"].as_str(), body["rev"].as_i64()), (Some("New.md"), Some(2)));
    assert_eq!((body["moved"]["path"].as_str(), body["moved"]["deleted"].as_bool()), (Some("Old.md"), Some(true)));
    let (_, page) = h.get(&format!("/v1/vaults/{vault}/changes?since=1")).await;
    assert_eq!(page["changes"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn versions_list_what_a_path_held() {
    let h = harness();
    let vault = h.vault().await;
    h.put(&vault, "a.md", 0, b"one").await;
    h.put(&vault, "a.md", 1, b"two").await;
    let (status, body) = h.get(&format!("/v1/vaults/{vault}/versions?path=A.md&since=0")).await;
    assert_eq!(status, StatusCode::OK);
    let hashes: Vec<_> = body["versions"].as_array().unwrap().iter().map(|v| v["hash"].as_str().unwrap().to_string()).collect();
    assert_eq!(hashes, [hash(b"one"), hash(b"two")]);
    assert_eq!(h.get(&format!("/v1/vaults/{vault}/versions?path=..%2Fa")).await.0, StatusCode::BAD_REQUEST);
}

// Hosted in the app, turning the server off must end kept-alive connections.
#[tokio::test]
async fn stopping_closes_open_connections() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let dir = tempfile::tempdir().unwrap();
    let mut config = Config::new(dir.path().to_path_buf(), KEY.to_string());
    config.port = 0;
    let server = Server::bind(config).await.unwrap();
    let address = server.local_addr().unwrap();
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let running = tokio::spawn(server.run(async {
        let _ = stopped.await;
    }));
    let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
    stream.write_all(b"GET /v1/health HTTP/1.1\r\nhost: x\r\n\r\n").await.unwrap();
    let mut buffer = [0u8; 2048];
    assert!(stream.read(&mut buffer).await.unwrap() > 0);
    stop.send(()).unwrap();
    running.await.unwrap();
    let closed = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut buffer)).await.expect("still open");
    assert!(matches!(closed, Ok(0) | Err(_)));
}
