// The MCP server for agents, wherever the notes are: its tools, protocol,
// settings and access rules. The desktop app serves vaults on its own disk
// with it (src-tauri/src/mcp), the sync server the vaults it keeps (web.rs,
// stored.rs). Where notes come from is a `Notebook`.
pub mod config;
pub mod guard;
pub mod http;
pub mod links;
pub mod note_file;
pub mod notebook;
pub mod stored;
pub mod tools;
