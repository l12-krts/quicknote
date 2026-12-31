// The server end to end: started on a free port over a temporary vault and
// driven with plain HTTP, as an agent behind a tunnel would.
use super::server::{self, Host, Running};
use crate::vault::Vault;
use quicknote_sync::agents::config::{self, Config};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

struct Reply {
    status: u16,
    headers: String,
    body: String,
}

impl Reply {
    fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap_or(Value::Null)
    }
}

async fn send(port: u16, method: &str, path: &str, headers: &[(&str, &str)], body: &str) -> Reply {
    let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let mut request = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Length: {}\r\n", body.len());
    for (name, value) in headers {
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    request.push_str("\r\n");
    request.push_str(body);
    // A refused request may be answered (and closed) before it's all sent.
    let _ = stream.write_all(request.as_bytes()).await;
    let mut raw = Vec::new();
    let _ = stream.read_to_end(&mut raw).await;
    let text = String::from_utf8_lossy(&raw).into_owned();
    let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
    let status = head.split(' ').nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
    Reply { status, headers: head.to_lowercase(), body: body.to_string() }
}

type Changes = Arc<Mutex<Vec<(String, Vec<String>)>>>;

struct Fixture {
    base: PathBuf,
    running: Option<Running>,
    port: u16,
    key: String,
    changes: Changes,
}

impl Fixture {
    async fn start(edit: impl FnOnce(&mut Config)) -> Fixture {
        let base = std::env::temp_dir().join(format!("qn-mcp-e2e-{}-{}", crate::vault::now_millis(), rand_suffix()));
        // The vault that isn't shared lies inside the folder of the one that
        // is (the hard case), and has a note.
        fs::create_dir_all(base.join("one/Private")).unwrap();
        fs::write(base.join("one/Private/Secret.md"), "unshared").unwrap();
        let vaults = vec![
            Vault { id: "vone".into(), name: "Notes".into(), path: base.join("one").to_string_lossy().into_owned() },
            Vault { id: "vtwo".into(), name: "Private".into(), path: base.join("one/Private").to_string_lossy().into_owned() },
        ];
        let changes = Arc::new(Mutex::new(Vec::new()));
        let sink = changes.clone();
        let host = Host {
            vaults: Box::new(move || vaults.clone()),
            changed: Box::new(move |vault, paths| sink.lock().unwrap().push((vault.to_string(), paths.to_vec()))),
        };
        let mut config = Config { enabled: true, port: 0, key: config::new_key().unwrap(), all_vaults: false, vaults: vec!["vone".into()], ..Config::default() };
        edit(&mut config);
        let key = config.key.clone();
        let running = server::start(config, host).unwrap();
        Fixture { base, port: running.port, running: Some(running), key, changes }
    }

    fn auth(&self) -> String {
        format!("Bearer {}", self.key)
    }

    async fn rpc_with(&self, path: &str, auth: Option<&str>, message: Value) -> Reply {
        let mut headers = vec![("Content-Type", "application/json"), ("Accept", "application/json, text/event-stream"), ("MCP-Protocol-Version", "2025-06-18")];
        if let Some(auth) = auth {
            headers.push(("Authorization", auth));
        }
        send(self.port, "POST", path, &headers, &message.to_string()).await
    }

    async fn rpc(&self, method: &str, params: Value) -> Value {
        let reply = self.rpc_with("/mcp", Some(&self.auth()), json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params })).await;
        assert_eq!(reply.status, 200, "{}", reply.body);
        assert!(reply.headers.contains("content-type: application/json"));
        reply.json()
    }

    // A tool's result, and its first text block.
    async fn tool(&self, name: &str, arguments: Value) -> (Value, String) {
        let reply = self.rpc("tools/call", json!({ "name": name, "arguments": arguments })).await;
        let result = reply["result"].clone();
        let text = result["content"][0]["text"].as_str().unwrap_or("").to_string();
        (result, text)
    }

    async fn tool_json(&self, name: &str, arguments: Value) -> Value {
        let (result, text) = self.tool(name, arguments).await;
        assert!(result.get("isError").is_none(), "{name}: {text}");
        serde_json::from_str(&text).unwrap()
    }

    async fn stop(mut self) {
        self.running.take().unwrap().stop().await;
        fs::remove_dir_all(&self.base).unwrap();
    }
}

fn rand_suffix() -> u32 {
    let mut bytes = [0u8; 4];
    getrandom::fill(&mut bytes).unwrap();
    u32::from_le_bytes(bytes)
}

#[tokio::test]
async fn refuses_strangers() {
    let f = Fixture::start(|_| {}).await;
    let ping = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" });
    assert_eq!(f.rpc_with("/mcp", None, ping.clone()).await.status, 401);
    let wrong = f.rpc_with("/mcp", Some("Bearer qnk_wrong"), ping.clone()).await;
    assert_eq!(wrong.status, 401);
    assert!(wrong.headers.contains("www-authenticate: bearer"));
    assert!(!wrong.body.contains(&f.key));
    assert_eq!(f.rpc_with("/mcp", Some(&format!("Basic {}", f.key)), ping.clone()).await.status, 401);
    // The key in the path is off by default.
    assert_eq!(f.rpc_with(&format!("/mcp/{}", f.key), None, ping.clone()).await.status, 404);
    assert_eq!(f.rpc_with("/other", Some(&f.auth()), ping.clone()).await.status, 404);
    // Web pages (DNS rebinding) are refused even with the key.
    let auth = f.auth();
    let from_page = send(f.port, "POST", "/mcp", &[("Authorization", &auth), ("Content-Type", "application/json"), ("Origin", "http://evil.example")], &ping.to_string()).await;
    assert_eq!(from_page.status, 403);
    assert!(!from_page.headers.contains("access-control-allow-origin"));
    // No event stream to GET, no session to DELETE.
    let get = send(f.port, "GET", "/mcp", &[("Authorization", &auth)], "").await;
    assert_eq!(get.status, 405);
    assert!(get.headers.contains("allow: post"));
    assert_eq!(send(f.port, "DELETE", "/mcp", &[("Authorization", &auth)], "").await.status, 405);
    // Wrong content type, too large, unknown protocol version.
    assert_eq!(send(f.port, "POST", "/mcp", &[("Authorization", &auth), ("Content-Type", "text/plain")], &ping.to_string()).await.status, 415);
    let big = format!("{{\"x\":\"{}\"}}", "a".repeat(5 * 1024 * 1024));
    assert_eq!(send(f.port, "POST", "/mcp", &[("Authorization", &auth), ("Content-Type", "application/json")], &big).await.status, 413);
    assert_eq!(send(f.port, "POST", "/mcp", &[("Authorization", &auth), ("Content-Type", "application/json"), ("MCP-Protocol-Version", "1999-01-01")], &ping.to_string()).await.status, 400);
    // After ten wrong keys the client is locked out (and turned away at once)…
    for _ in 0..10 {
        f.rpc_with("/mcp", Some("Bearer nope"), ping.clone()).await;
    }
    let locked = f.rpc_with("/mcp", Some("Bearer nope"), ping.clone()).await;
    assert_eq!(locked.status, 429);
    assert!(locked.headers.contains("retry-after:"));
    assert!(locked.headers.contains("connection: close"));
    // …but the key still gets in: every request here came from 127.0.0.1, as
    // through a tunnel that doesn't say who it forwards for, so a stranger's
    // wrong keys must not lock out the user's agents.
    assert_eq!(f.rpc_with("/mcp", Some(&f.auth()), ping.clone()).await.status, 200);
    f.stop().await;
}

#[tokio::test]
async fn strangers_cant_starve_the_key_holder() {
    let f = Fixture::start(|_| {}).await;
    let ping = json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" });
    // A flood without the key, each request claiming another address.
    for n in 0..100 {
        let ip = format!("198.51.100.{n}");
        send(f.port, "POST", "/mcp", &[("CF-Connecting-IP", &ip), ("Content-Type", "application/json")], &ping.to_string()).await;
    }
    let refused = send(f.port, "POST", "/mcp", &[("Content-Type", "application/json")], &ping.to_string()).await;
    assert_eq!(refused.status, 429);
    assert_eq!(f.rpc_with("/mcp", Some(&f.auth()), ping.clone()).await.status, 200);

    // Idle connections a stranger left open after being turned away are closed.
    let mut parked = Vec::new();
    for _ in 0..150 {
        let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", f.port)).await.unwrap();
        let _ = stream.write_all(b"POST /nope HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n").await;
        let mut answer = Vec::new();
        let _ = stream.read_to_end(&mut answer).await;
        assert!(String::from_utf8_lossy(&answer).starts_with("HTTP/1.1 404"));
        parked.push(stream);
    }
    assert_eq!(f.rpc_with("/mcp", Some(&f.auth()), ping).await.status, 200);
    f.stop().await;
}

#[tokio::test]
async fn speaks_mcp() {
    let f = Fixture::start(|_| {}).await;
    let init = f.rpc("initialize", json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } })).await;
    assert_eq!(init["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(init["result"]["serverInfo"]["name"], "quicknote");
    assert!(init["result"]["capabilities"]["tools"].is_object());
    let newer = f.rpc("initialize", json!({ "protocolVersion": "2099-01-01" })).await;
    assert_eq!(newer["result"]["protocolVersion"], quicknote_sync::agents::http::PROTOCOL_VERSIONS[0]);

    let note = f.rpc_with("/mcp", Some(&f.auth()), json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).await;
    assert_eq!(note.status, 202);
    assert!(note.body.is_empty());
    assert_eq!(f.rpc("ping", json!({})).await["result"], json!({}));
    assert_eq!(f.rpc("nope/nope", json!({})).await["error"]["code"], -32601);
    assert_eq!(f.rpc("tools/call", json!({ "name": "rm_rf" })).await["error"]["code"], -32602);

    // Batches: not in 2025-06-18, fine in 2025-03-26.
    let batch = json!([{ "jsonrpc": "2.0", "id": 1, "method": "ping" }, { "jsonrpc": "2.0", "id": 2, "method": "ping" }]);
    assert_eq!(f.rpc_with("/mcp", Some(&f.auth()), batch.clone()).await.json()["error"]["code"], -32600);
    let auth = f.auth();
    let old = send(f.port, "POST", "/mcp", &[("Authorization", &auth), ("Content-Type", "application/json")], &batch.to_string()).await;
    assert_eq!(old.json().as_array().map(Vec::len), Some(2));
    let parse = send(f.port, "POST", "/mcp", &[("Authorization", &auth), ("Content-Type", "application/json")], "{nope").await;
    assert_eq!(parse.status, 400);
    assert_eq!(parse.json()["error"]["code"], -32700);

    let tools = f.rpc("tools/list", json!({})).await;
    let names: Vec<&str> = tools["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert!(names.contains(&"edit_note") && names.contains(&"move_folder"));
    f.stop().await;
}

#[tokio::test]
async fn works_on_notes() {
    let f = Fixture::start(|_| {}).await;
    // Only the shared vault is there.
    let vaults = f.tool_json("list_vaults", json!({})).await;
    assert_eq!(vaults["vaults"], json!([{ "id": "vone", "name": "Notes" }]));
    let (hidden, text) = f.tool("list_folder", json!({ "vault": "vtwo" })).await;
    assert_eq!(hidden["isError"], true);
    assert!(!text.contains(&f.base.to_string_lossy().into_owned()));

    // Create, then read.
    let created = f.tool_json("create_note", json!({ "folder": "Projects", "title": "Roadmap", "content": "# Q1\n\n- [ ] Ship\n" })).await;
    assert_eq!(created["path"], "Projects/Roadmap.md");
    let id = created["id"].as_str().unwrap().to_string();
    assert!(id.starts_with("n-"));
    let index = f.tool_json("create_note", json!({ "title": "Index", "content": "See [[Roadmap]]." })).await;
    let (read, meta) = f.tool("read_note", json!({ "id": id })).await;
    assert_eq!(read["content"][1]["text"], "# Q1\n\n- [ ] Ship\n");
    let version = serde_json::from_str::<Value>(&meta).unwrap()["version"].as_str().unwrap().to_string();
    let on_disk = fs::read_to_string(f.base.join("one/Projects/Roadmap.md")).unwrap();
    assert!(on_disk.starts_with(&format!("<!-- quicknote: {{\"id\":\"{id}\",\"createdAt\":")));

    // Edit with the version read; a stale version is refused.
    let edited = f.tool_json("edit_note", json!({ "path": "Projects/Roadmap", "edits": [{ "old_text": "- [ ] Ship", "new_text": "- [x] Ship" }], "append": "- [ ] Tell people", "expected_version": version })).await;
    assert_ne!(edited["version"], json!(version));
    let (stale, why) = f.tool("update_note", json!({ "path": "Projects/Roadmap.md", "content": "gone", "expected_version": version })).await;
    assert_eq!(stale["isError"], true);
    assert!(why.contains("changed since you read it"));
    let (_, body) = f.tool("read_note", json!({ "path": "Projects/Roadmap.md" })).await;
    assert!(body.contains("\"id\""));

    // Search, links.
    let found = f.tool_json("search_notes", json!({ "query": "TELL people" })).await;
    assert_eq!(found["hits"][0]["path"], "Projects/Roadmap.md");
    let links = f.tool_json("get_links", json!({ "path": "Projects/Roadmap.md" })).await;
    assert_eq!(links["backlinks"], json!(["Index.md"]));

    // Rename + move rewrites the link to it.
    let moved = f.tool_json("move_note", json!({ "id": id, "folder": "Archive", "title": "Plan 2025" })).await;
    assert_eq!(moved["to"], "Archive/Plan 2025.md");
    assert_eq!(moved["relinked"], json!(["Index.md"]));
    let (read_index, _) = f.tool("read_note", json!({ "path": index["path"] })).await;
    assert_eq!(read_index["content"][1]["text"], "See [[Plan 2025]].");

    // Paths can't leave the vault or reach the trash.
    for bad in ["../x.md", "/etc/passwd", ".trash/x.md", "a/../../x.md", "Private/Secret", "private/secret.md", "Private%2FSecret"] {
        let (result, text) = f.tool("read_note", json!({ "path": bad })).await;
        assert_eq!(result["isError"], true, "{bad}");
        assert!(!text.contains(&f.base.to_string_lossy().into_owned()));
    }
    for folder in [".trash", "Private"] {
        let (result, _) = f.tool("create_note", json!({ "folder": folder, "title": "x" })).await;
        assert_eq!(result["isError"], true, "{folder}");
    }
    let (result, _) = f.tool("delete_folder", json!({ "path": "Private" })).await;
    assert_eq!(result["isError"], true);
    let found = f.tool_json("search_notes", json!({ "query": "unshared" })).await;
    assert_eq!(found["hits"], json!([]));
    assert!(f.base.join("one/Private/Secret.md").is_file());

    // Folders, and deletes to .trash.
    assert_eq!(f.tool_json("create_folder", json!({ "path": "Later/Ideas" })).await["created"], true);
    assert_eq!(f.tool_json("move_folder", json!({ "path": "Archive", "to": "Later/Archive" })).await["to"], "Later/Archive");
    let deleted = f.tool_json("delete_note", json!({ "path": "Later/Archive/Plan 2025" })).await;
    assert!(deleted["trash"].as_str().unwrap().starts_with(".trash/"));
    assert!(f.base.join("one").join(deleted["trash"].as_str().unwrap()).is_file());
    f.tool_json("delete_folder", json!({ "path": "Later" })).await;
    let listing = f.tool_json("list_folder", json!({ "recursive": true })).await;
    assert_eq!(listing["notes"].as_array().unwrap().len(), 1);
    assert_eq!(listing["folders"], json!(["Projects"]));

    // Resources.
    let resources = f.rpc("resources/list", json!({})).await;
    let uri = resources["result"]["resources"][0]["uri"].as_str().unwrap().to_string();
    assert_eq!(uri, "quicknote://vone/Index.md");
    assert_eq!(resources["result"]["resources"].as_array().unwrap().len(), 1);
    assert_eq!(f.rpc("resources/read", json!({ "uri": "quicknote://vone/Private/Secret.md" })).await["error"]["code"], -32002);
    let contents = f.rpc("resources/read", json!({ "uri": uri })).await;
    assert_eq!(contents["result"]["contents"][0]["text"], "See [[Plan 2025]].");
    assert_eq!(f.rpc("resources/read", json!({ "uri": "quicknote://vtwo/x.md" })).await["error"]["code"], -32002);

    // The app heard about every change.
    let changes = f.changes.lock().unwrap().clone();
    assert!(changes.iter().all(|(vault, _)| vault == "vone"));
    assert!(changes.iter().any(|(_, paths)| paths.contains(&"Archive/Plan 2025.md".to_string())));
    f.stop().await;
}

#[tokio::test]
async fn read_only_and_key_in_path() {
    let f = Fixture::start(|config| {
        config.read_only = true;
        config.key_in_path = true;
    })
    .await;
    fs::write(f.base.join("one/Hello.md"), "hi").unwrap();
    let path = format!("/mcp/{}", f.key);
    let reply = f.rpc_with(&path, None, json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" })).await;
    assert_eq!(reply.status, 200);
    assert_eq!(reply.json()["result"]["tools"].as_array().unwrap().len(), 5);
    assert_eq!(f.rpc_with("/mcp/qnk_wrong", None, json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" })).await.status, 401);
    let refused = f.rpc("tools/call", json!({ "name": "delete_note", "arguments": { "path": "Hello.md" } })).await;
    assert_eq!(refused["error"]["code"], -32602);
    assert!(f.base.join("one/Hello.md").exists());
    // A file without a header reads as plain Markdown.
    let (read, _) = f.tool("read_note", json!({ "path": "Hello" })).await;
    assert_eq!(read["content"][1]["text"], "hi");
    f.stop().await;
}

#[tokio::test]
async fn frees_the_port_when_stopped() {
    let f = Fixture::start(|_| {}).await;
    let port = f.port;
    let base = f.base.clone();
    let config = Config { enabled: true, port, key: f.key.clone(), ..Config::default() };
    let host = || Host { vaults: Box::new(Vec::new), changed: Box::new(|_, _| {}) };
    // Taken while running.
    let busy = server::start(config.clone(), host()).err().unwrap();
    assert_eq!(busy.kind(), std::io::ErrorKind::AddrInUse);
    f.stop().await;
    let again = server::start(config, host()).unwrap();
    again.stop().await;
    assert!(!base.exists());
}
