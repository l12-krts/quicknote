use super::*;
use crate::store::Store;
use axum::http::Request as HttpRequest;
use http_body_util::BodyExt;
use sha2::{Digest, Sha256};
use tower::ServiceExt;

const KEY: &str = "test-key-0123456789";

fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

struct Site {
    dir: tempfile::TempDir,
    app: Router,
}

struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    bytes: Vec<u8>,
}

impl Reply {
    fn json(&self) -> Value {
        serde_json::from_slice(&self.bytes).unwrap_or(Value::Null)
    }
    fn header(&self, name: &str) -> &str {
        self.headers.get(name).and_then(|v| v.to_str().ok()).unwrap_or("")
    }
}

fn site() -> Site {
    let dir = tempfile::tempdir().unwrap();
    let pages = dir.path().join("pages");
    std::fs::create_dir_all(pages.join("assets")).unwrap();
    std::fs::write(pages.join("index.html"), "<!doctype html>app").unwrap();
    std::fs::write(pages.join("assets/app-1.js"), "let plain").unwrap();
    std::fs::write(pages.join("assets/app-1.js.gz"), "squeezed").unwrap();
    std::fs::write(pages.join(".secret"), "no").unwrap();
    let data = dir.path().join("data");
    let mut state = api::AppState::new(Store::open(&data).unwrap(), KEY.to_string(), 1024 * 1024, 60, false);
    state.shared_address = true;
    let app = router(Arc::new(state), &pages, &data).unwrap();
    Site { dir, app }
}

impl Site {
    async fn send(&self, method: &str, uri: &str, headers: &[(&str, &str)], body: impl Into<Vec<u8>>) -> Reply {
        let mut request = HttpRequest::builder().method(method).uri(uri);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let response = self.app.clone().oneshot(request.body(Body::from(body.into())).unwrap()).await.unwrap();
        let (status, headers) = (response.status(), response.headers().clone());
        Reply { status, headers, bytes: response.into_body().collect().await.unwrap().to_bytes().to_vec() }
    }

    // As the page does.
    async fn ask(&self, method: &str, uri: &str, body: Value) -> Reply {
        let text = if body.is_null() { String::new() } else { body.to_string() };
        self.send(method, uri, &[(PAGE_HEADER, "1"), ("content-type", "application/json")], text).await
    }

    async fn vault(&self, name: &str) -> String {
        let reply = self.ask("POST", "/web/vaults", json!({ "name": name })).await;
        assert_eq!(reply.status, StatusCode::CREATED);
        reply.json()["id"].as_str().unwrap().to_string()
    }

    async fn put(&self, vault: &str, path: &str, base: i64, bytes: &[u8]) -> Value {
        let uri = format!("/web/vaults/{vault}/files?path={}&base={base}&hash={}&device=web-1&name=Phone", path.replace(' ', "%20"), hash(bytes));
        let reply = self.send("PUT", &uri, &[(PAGE_HEADER, "1")], bytes).await;
        assert_eq!(reply.status, StatusCode::OK, "{path}: {:?}", reply.json());
        reply.json()
    }

    async fn paths(&self, vault: &str) -> Vec<String> {
        let page = self.ask("GET", &format!("/web/vaults/{vault}/changes"), Value::Null).await.json();
        let mut paths: Vec<String> =
            page["changes"].as_array().unwrap().iter().filter(|r| r["deleted"] == false).map(|r| r["path"].as_str().unwrap().to_string()).collect();
        paths.sort();
        paths
    }

    async fn text(&self, vault: &str, path: &str) -> String {
        let reply = self.send("GET", &format!("/web/vaults/{vault}/asset/{}", path.replace(' ', "%20")), &[], "").await;
        assert_eq!(reply.status, StatusCode::OK, "{path}");
        String::from_utf8(reply.bytes).unwrap()
    }

    async fn agents_key(&self) -> String {
        self.ask("GET", "/web/mcp", Value::Null).await.json()["config"]["key"].as_str().unwrap().to_string()
    }

    async fn rpc(&self, key: &str, method: &str, params: Value) -> Reply {
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params }).to_string();
        self.send("POST", "/mcp", &[("authorization", &format!("Bearer {key}")), ("content-type", "application/json")], body).await
    }

    // A tool's result: its first text, parsed when it's JSON, and whether it
    // failed.
    async fn tool(&self, name: &str, args: Value) -> (Value, bool) {
        let key = self.agents_key().await;
        let reply = self.rpc(&key, "tools/call", json!({ "name": name, "arguments": args })).await.json();
        let text = reply["result"]["content"][0]["text"].as_str().unwrap_or_else(|| panic!("{name}: {reply}")).to_string();
        (serde_json::from_str(&text).unwrap_or(Value::String(text)), reply["result"]["isError"] == true)
    }
}

#[tokio::test]
async fn only_the_page_may_ask() {
    let site = site();
    let vault = site.vault("Notes").await;
    site.put(&vault, "a.png", 0, b"png").await;
    for (method, uri) in [
        ("GET", "/web/sync".to_string()),
        ("GET", "/web/mcp".to_string()),
        ("POST", "/web/mcp/key".to_string()),
        ("GET", "/web/vaults".to_string()),
        ("DELETE", format!("/web/vaults/{vault}/files?path=a.png&base=1")),
    ] {
        let reply = site.send(method, &uri, &[], "").await;
        assert_eq!(reply.status, StatusCode::FORBIDDEN, "{method} {uri}");
        assert!(!String::from_utf8_lossy(&reply.bytes).contains(KEY));
    }
    // A preflight for the header gets no permission, unlike /v1.
    let asked = [("origin", "https://evil.example"), ("access-control-request-method", "GET"), ("access-control-request-headers", PAGE_HEADER)];
    for uri in ["/web/sync", "/web/vaults", "/", "/mcp"] {
        let reply = site.send("OPTIONS", uri, &asked, "").await;
        assert!(!reply.headers.contains_key("access-control-allow-origin"), "{uri}");
    }
    assert_eq!(site.send("OPTIONS", "/v1/vaults", &asked, "").await.header("access-control-allow-origin"), "*");
    // Another site can't show a file either.
    let uri = format!("/web/vaults/{vault}/asset/a.png");
    assert_eq!(site.send("GET", &uri, &[("sec-fetch-site", "cross-site")], "").await.status, StatusCode::FORBIDDEN);
    assert_eq!(site.send("GET", &uri, &[("sec-fetch-site", "same-origin")], "").await.status, StatusCode::OK);
}

#[tokio::test]
async fn devices_and_the_page_share_the_vaults() {
    let site = site();
    let vault = site.vault("Notes").await;
    site.put(&vault, "Plan.md", 0, b"hello").await;
    let key = site.ask("GET", "/web/sync", Value::Null).await.json()["key"].as_str().unwrap().to_string();
    let bearer = format!("Bearer {key}");
    assert_eq!(site.send("GET", "/v1/vaults", &[], "").await.status, StatusCode::UNAUTHORIZED);
    let seen = site.send("GET", &format!("/v1/vaults/{vault}/changes"), &[("authorization", &bearer)], "").await.json();
    assert_eq!(seen["changes"][0]["path"], "Plan.md");
    // Behind one address, someone's wrong guesses don't lock a device out.
    for _ in 0..20 {
        site.send("GET", "/v1/vaults", &[("authorization", "Bearer wrong")], "").await;
    }
    assert_eq!(site.send("GET", "/v1/vaults", &[("authorization", "Bearer wrong")], "").await.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(site.send("GET", "/v1/vaults", &[("authorization", &bearer)], "").await.status, StatusCode::OK);
    assert_eq!(site.send("GET", "/v1/vaults", &[("authorization", "Bearer wrong")], "").await.status, StatusCode::TOO_MANY_REQUESTS);
}

#[tokio::test]
async fn vaults_are_renamed() {
    let site = site();
    let vault = site.vault("Notes").await;
    assert_eq!(site.ask("PATCH", &format!("/web/vaults/{vault}"), json!({ "name": " Work " })).await.json()["name"], "Work");
    assert_eq!(site.ask("PATCH", &format!("/web/vaults/{vault}"), json!({ "name": " " })).await.status, StatusCode::BAD_REQUEST);
    assert_eq!(site.ask("PATCH", &format!("/web/vaults/{}", "0".repeat(32)), json!({ "name": "x" })).await.status, StatusCode::NOT_FOUND);
    assert_eq!(site.ask("GET", "/web/vaults", Value::Null).await.json()["vaults"][0]["name"], "Work");
}

#[tokio::test]
async fn texts_come_in_bunches() {
    let site = site();
    let vault = site.vault("Notes").await;
    site.put(&vault, "a.md", 0, b"one").await;
    site.put(&vault, "b.md", 0, "zwei ü".as_bytes()).await;
    let asked = json!({ "hashes": [hash(b"one"), hash("zwei ü".as_bytes()), hash(b"never")] });
    let texts = site.ask("POST", "/web/texts", asked).await.json()["texts"].clone();
    assert_eq!(texts[hash(b"one")], "one");
    assert_eq!(texts[hash("zwei ü".as_bytes())], "zwei ü");
    assert!(texts.as_object().unwrap().contains_key(&hash(b"never")) && texts[hash(b"never")].is_null());
    assert_eq!(site.ask("POST", "/web/texts", json!({ "hashes": ["../../etc/passwd"] })).await.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn files_are_shown_safely() {
    let site = site();
    let vault = site.vault("Notes").await;
    site.put(&vault, "attachments/clip one.mp4", 0, b"0123456789").await;
    site.put(&vault, "x.svg", 0, b"<svg onload='alert(1)'/>").await;
    site.put(&vault, "x.html", 0, b"<script>alert(1)</script>").await;
    site.put(&vault, "x.pdf", 0, b"%PDF").await;
    let clip = format!("/web/vaults/{vault}/asset/attachments/clip%20one.mp4");
    let whole = site.send("GET", &clip, &[], "").await;
    assert_eq!((whole.status, whole.bytes.as_slice()), (StatusCode::OK, b"0123456789".as_slice()));
    assert_eq!((whole.header("content-type"), whole.header("accept-ranges")), ("video/mp4", "bytes"));
    for (range, status, body, says) in [
        ("bytes=0-1", 206, "01", "bytes 0-1/10"),
        ("bytes=4-", 206, "456789", "bytes 4-9/10"),
        ("bytes=-3", 206, "789", "bytes 7-9/10"),
        ("bytes=8-99", 206, "89", "bytes 8-9/10"),
        ("bytes=10-", 416, "", "bytes */10"),
        ("bytes=0-1,4-5", 200, "0123456789", ""),
    ] {
        let part = site.send("GET", &clip, &[("range", range)], "").await;
        assert_eq!((part.status.as_u16(), String::from_utf8_lossy(&part.bytes).as_ref(), part.header("content-range")), (status, body, says), "{range}");
        assert_eq!(part.header("content-length"), body.len().to_string());
    }
    assert_eq!(site.send("GET", &clip, &[("if-none-match", whole.header("etag"))], "").await.status, StatusCode::NOT_MODIFIED);
    let svg = site.send("GET", &format!("/web/vaults/{vault}/asset/x.svg"), &[], "").await;
    assert!(svg.header("content-security-policy").contains("sandbox") && svg.header("content-security-policy").contains("default-src 'none'"));
    let html = site.send("GET", &format!("/web/vaults/{vault}/asset/x.html"), &[], "").await;
    assert_eq!((html.header("content-type"), html.header("content-disposition"), html.header("x-content-type-options")), ("application/octet-stream", "attachment", "nosniff"));
    let pdf = site.send("GET", &format!("/web/vaults/{vault}/asset/x.pdf"), &[], "").await;
    assert_eq!((pdf.header("content-type"), pdf.header("content-security-policy")), ("application/pdf", ""));
    assert_eq!(site.send("GET", &format!("/web/vaults/{vault}/asset/..%2F..%2Fdata%2Faccess-key"), &[], "").await.status, StatusCode::BAD_REQUEST);
    assert_eq!(site.send("GET", &format!("/web/vaults/{vault}/asset/none.png"), &[], "").await.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn deleted_files_come_back() {
    let site = site();
    let vault = site.vault("Notes").await;
    let first = site.put(&vault, "Old.md", 0, b"keep me").await;
    let renamed = site.put(&vault, "Draft.md", 0, b"draft").await;
    // A rename is no delete.
    let uri = format!("/web/vaults/{vault}/files?path=Final.md&base=0&hash={}&reuse=1&from=Draft.md&fromBase={}", hash(b"draft"), renamed["rev"]);
    assert_eq!(site.ask("PUT", &uri, Value::Null).await.status, StatusCode::OK);
    let list = format!("/web/vaults/{vault}/deleted");
    assert_eq!(site.ask("GET", &list, Value::Null).await.json()["files"], json!([]));
    let gone = site.ask("DELETE", &format!("/web/vaults/{vault}/files?path=Old.md&base={}", first["rev"]), Value::Null).await.json();
    let files = site.ask("GET", &list, Value::Null).await.json()["files"].clone();
    assert_eq!(files.as_array().unwrap().len(), 1);
    assert_eq!((&files[0]["path"], &files[0]["rev"], &files[0]["size"]), (&json!("Old.md"), &gone["rev"], &json!(7)));
    let back = format!("/web/vaults/{vault}/files?path=Old.md&base={}&hash={}&reuse=1", files[0]["rev"], files[0]["hash"].as_str().unwrap());
    assert_eq!(site.ask("PUT", &back, Value::Null).await.status, StatusCode::OK);
    assert_eq!(site.text(&vault, "Old.md").await, "keep me");
    assert_eq!(site.ask("GET", &list, Value::Null).await.json()["files"], json!([]));
}

#[tokio::test]
async fn serves_the_app() {
    let site = site();
    let home = site.send("GET", "/", &[], "").await;
    assert_eq!((home.status, home.header("content-type"), home.header("cache-control")), (StatusCode::OK, "text/html; charset=utf-8", "no-cache"));
    assert_eq!(home.header("x-frame-options"), "SAMEORIGIN");
    let plain = site.send("GET", "/assets/app-1.js", &[], "").await;
    assert_eq!((plain.bytes.as_slice(), plain.header("content-encoding")), (b"let plain".as_slice(), ""));
    assert!(plain.header("cache-control").contains("immutable"));
    let small = site.send("GET", "/assets/app-1.js", &[("accept-encoding", "gzip, br")], "").await;
    assert_eq!((small.bytes.as_slice(), small.header("content-encoding"), small.header("content-type")), (b"squeezed".as_slice(), "gzip", "text/javascript; charset=utf-8"));
    for uri in ["/.secret", "/assets/app-1.js.gz", "/../data/access-key", "/nope", "/v1/nope", "/web/nope"] {
        assert_eq!(site.send("GET", uri, &[], "").await.status, StatusCode::NOT_FOUND, "{uri}");
    }
    assert!(router(Arc::new(api::AppState::new(Store::open(&site.dir.path().join("other")).unwrap(), KEY.into(), 1, 1, false)), site.dir.path(), site.dir.path()).is_err());
}

#[tokio::test]
async fn agents_settings() {
    let site = site();
    let (one, two) = (site.vault("One").await, site.vault("Two").await);
    let key = site.agents_key().await;
    assert_ne!(key, KEY);
    assert_eq!(site.rpc(&key, "ping", json!({})).await.status, StatusCode::OK);
    // Neither key opens the other's door.
    assert_eq!(site.rpc(KEY, "ping", json!({})).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(site.send("GET", "/v1/vaults", &[("authorization", &format!("Bearer {key}"))], "").await.status, StatusCode::UNAUTHORIZED);

    let names = |vaults: &Value| vaults["vaults"].as_array().unwrap().iter().map(|v| v["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert_eq!(names(&site.tool("list_vaults", json!({})).await.0), [one.clone(), two.clone()]);
    site.ask("PATCH", "/web/mcp", json!({ "allVaults": false, "vaults": [two], "readOnly": true })).await;
    assert_eq!(names(&site.tool("list_vaults", json!({})).await.0), [two.clone()]);
    let (message, failed) = site.tool("list_folder", json!({ "vault": one })).await;
    assert!(failed && message.as_str().unwrap().contains("No shared vault"));
    let tools = site.rpc(&key, "tools/list", json!({})).await.json()["result"]["tools"].to_string();
    assert!(tools.contains("read_note") && !tools.contains("create_note"));
    let refused = site.rpc(&key, "tools/call", json!({ "name": "create_note", "arguments": { "title": "x" } })).await.json();
    assert!(refused["error"]["message"].as_str().unwrap().contains("Unknown tool"));

    // A new key replaces the old one at once, and settings are kept on disk.
    let next = site.ask("POST", "/web/mcp/key", Value::Null).await.json()["config"]["key"].as_str().unwrap().to_string();
    assert_eq!(site.rpc(&key, "ping", json!({})).await.status, StatusCode::UNAUTHORIZED);
    assert_eq!(site.rpc(&next, "ping", json!({})).await.status, StatusCode::OK);
    let saved = config::load(&site.dir.path().join("data").join(config::FILE_NAME)).unwrap();
    assert!(saved.key == next && saved.read_only && saved.vaults == [two]);
    site.ask("PATCH", "/web/mcp", json!({ "enabled": false })).await;
    assert_eq!(site.rpc(&next, "ping", json!({})).await.status, StatusCode::NOT_FOUND);
    assert_eq!(site.ask("PATCH", "/web/mcp", json!({ "key": "mine" })).await.status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn agents_work_on_the_vaults() {
    let site = site();
    let vault = site.vault("Notes").await;
    site.put(&vault, "Projects/Roadmap.md", 0, b"First [[Ideas]].\nThen ship.").await;
    site.put(&vault, "Projects/logo.png", 0, b"png").await;
    let tools = site.rpc(&site.agents_key().await, "tools/list", json!({})).await.json()["result"]["tools"].to_string();
    assert!(tools.contains("move_folder") && !tools.contains("create_folder"));

    let (made, _) = site.tool("create_note", json!({ "title": "Ideas", "content": "See [[Projects/Roadmap]]" })).await;
    assert_eq!(made["path"], "Ideas.md");
    let (twin, _) = site.tool("create_note", json!({ "title": "Ideas" })).await;
    assert_eq!(twin["path"], "Ideas 1.md");
    // A folder that's there keeps its spelling; a new one comes with the note.
    assert_eq!(site.tool("create_note", json!({ "title": "Plan", "folder": "projects/2027" })).await.0["path"], "Projects/2027/Plan.md");

    let (top, _) = site.tool("list_folder", json!({})).await;
    assert_eq!((top["folders"].clone(), top["notes"].as_array().unwrap().len()), (json!(["Projects"]), 2));
    let (inside, _) = site.tool("list_folder", json!({ "folder": "projects" })).await;
    assert_eq!((&inside["folders"], &inside["files"][0]["path"]), (&json!(["Projects/2027"]), &json!("Projects/logo.png")));
    assert!(site.tool("list_folder", json!({ "folder": "None" })).await.1);

    let (hits, _) = site.tool("search_notes", json!({ "query": "SHIP then" })).await;
    assert_eq!((&hits["hits"][0]["path"], &hits["hits"][0]["matches"][0]["line"]), (&json!("Projects/Roadmap.md"), &json!(2)));
    let (links, _) = site.tool("get_links", json!({ "path": "Ideas" })).await;
    assert_eq!((&links["outgoing"][0]["path"], &links["backlinks"]), (&json!("Projects/Roadmap.md"), &json!(["Projects/Roadmap.md"])));

    // An edit needs the note to be as it was read.
    let (read, _) = site.tool("read_note", json!({ "id": made["id"] })).await;
    let version = read["version"].clone();
    let edit = json!({ "path": "Ideas", "append": "More", "expected_version": version });
    assert!(!site.tool("edit_note", edit.clone()).await.1);
    let (message, failed) = site.tool("edit_note", edit).await;
    assert!(failed && message.as_str().unwrap().contains("changed since you read it"));

    // Moves keep links working, and are one step for every device.
    let (moved, _) = site.tool("move_note", json!({ "path": "Ideas", "title": "Big ideas", "folder": "Inbox" })).await;
    assert_eq!((&moved["to"], &moved["relinked"]), (&json!("Inbox/Big ideas.md"), &json!(["Projects/Roadmap.md"])));
    assert!(site.text(&vault, "Projects/Roadmap.md").await.contains("[[Big ideas]]"));
    assert!(site.tool("move_note", json!({ "path": "Ideas 1", "title": "Big ideas", "folder": "inbox" })).await.1);
    let (renamed, _) = site.tool("move_folder", json!({ "path": "projects", "to": "Work/Projects" })).await;
    assert_eq!((&renamed["from"], &renamed["to"], &renamed["relinked"]), (&json!("Projects"), &json!("Work/Projects"), &json!(["Inbox/Big ideas.md"])));
    assert_eq!(site.paths(&vault).await, ["Ideas 1.md", "Inbox/Big ideas.md", "Work/Projects/2027/Plan.md", "Work/Projects/Roadmap.md", "Work/Projects/logo.png"]);
    assert!(site.tool("move_folder", json!({ "path": "Work", "to": "Work/Inner" })).await.1);
    assert!(site.tool("move_folder", json!({ "path": "Work", "to": "Inbox" })).await.1);
    // Only the case changes.
    assert_eq!(site.tool("move_folder", json!({ "path": "Work", "to": "WORK" })).await.0["to"], "WORK");
    assert!(site.paths(&vault).await.contains(&"WORK/Projects/logo.png".to_string()));

    // Deletes can be undone in the web app.
    let (gone, _) = site.tool("delete_folder", json!({ "path": "WORK/Projects" })).await;
    assert!(gone["trash"].as_str().unwrap().contains("60 days"));
    assert!(!site.tool("delete_note", json!({ "path": "Ideas 1" })).await.1);
    let deleted = site.ask("GET", &format!("/web/vaults/{vault}/deleted"), Value::Null).await.json()["files"].as_array().unwrap().len();
    assert_eq!((site.paths(&vault).await, deleted), (vec!["Inbox/Big ideas.md".to_string()], 4));

    for bad in ["../x", "a/../../b", ".trash/x", "", "a\u{0}b"] {
        assert!(site.tool("read_note", json!({ "path": bad })).await.1, "{bad}");
        assert!(site.tool("create_note", json!({ "title": "x", "folder": format!("{bad}/.git") })).await.1, "{bad}");
    }
}

#[tokio::test]
async fn an_agents_write_wakes_who_waits() {
    let site = site();
    let vault = site.vault("Notes").await;
    let page = site.ask("GET", &format!("/web/vaults/{vault}/changes"), Value::Null).await.json();
    let uri = format!("/web/vaults/{vault}/changes?since={}&epoch={}&wait=20", page["seq"], page["epoch"].as_str().unwrap());
    let started = std::time::Instant::now();
    let (woken, _) = tokio::join!(site.ask("GET", &uri, Value::Null), async {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        site.tool("create_note", json!({ "title": "Hello" })).await
    });
    assert_eq!(woken.json()["changes"][0]["path"], "Hello.md");
    assert!(started.elapsed().as_secs() < 5);
}
