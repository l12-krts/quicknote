// The MCP tools and resources: what an agent can see and do in the exposed
// vaults. Each tool's description and input schema is all an agent knows
// about it, so they say exactly what goes in and what comes back.
use super::notebook::{normalize, Note, Notebook, MAX_NOTE_BYTES};
use crate::paths::percent_decode;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

pub struct Context {
    pub vaults: Vec<Box<dyn Notebook>>,
    pub read_only: bool,
    // Folders exist on their own. Where they don't (the sync server), one
    // comes with its first note, and there's no tool that makes one.
    pub empty_folders: bool,
}

// A finished call: its result, and the files it changed per vault (for the
// app to pick up).
pub struct Outcome {
    pub result: Value,
    pub changed: Vec<(String, Vec<String>)>,
}

pub enum CallError {
    UnknownTool(String),
}

type ToolResult = Result<Outcome, String>;

// ---- Definitions -----------------------------------------------------------------------

const VAULT_PARAM: &str = "Vault id or name, from list_vaults. May be left out when only one vault is shared.";
const PATH_PARAM: &str = "The note's path inside the vault, like \"Projects/Roadmap.md\" (\".md\" may be left out). Give this or id.";
const ID_PARAM: &str = "The note's id (\"n-…\", from read_note), instead of path. Finds the note wherever it was moved.";
const VERSION_PARAM: &str = "The version read_note returned. If the note changed since, nothing is written and you get an error: read it again and redo the change.";

fn vault_prop() -> Value {
    json!({ "type": "string", "description": VAULT_PARAM })
}

fn note_props() -> serde_json::Map<String, Value> {
    let mut props = serde_json::Map::new();
    props.insert("vault".into(), vault_prop());
    props.insert("path".into(), json!({ "type": "string", "description": PATH_PARAM }));
    props.insert("id".into(), json!({ "type": "string", "description": ID_PARAM }));
    props
}

fn schema(props: serde_json::Map<String, Value>, required: &[&str]) -> Value {
    json!({ "type": "object", "properties": props, "required": required, "additionalProperties": false })
}

fn with(mut props: serde_json::Map<String, Value>, extra: Value) -> serde_json::Map<String, Value> {
    if let Value::Object(more) = extra {
        props.extend(more);
    }
    props
}

struct Tool {
    name: &'static str,
    title: &'static str,
    description: &'static str,
    writes: bool,
    destructive: bool,
    idempotent: bool,
    schema: fn() -> Value,
}

const CREATE_FOLDER: &str = "create_folder";

const TOOLS: &[Tool] = &[
    Tool {
        name: "list_vaults",
        title: "List vaults",
        description: "List the Quicknote vaults shared with you. A vault is a folder of Markdown notes; a note's file name is its title and its folder is its folder. Returns JSON: [{ id, name }] and whether the server is read-only. Every other tool takes one of these ids (or names) as `vault`.",
        writes: false,
        destructive: false,
        idempotent: true,
        schema: || schema(serde_json::Map::new(), &[]),
    },
    Tool {
        name: "list_folder",
        title: "List a folder",
        description: "List a folder of a vault: its subfolders, its notes (path, title, size in bytes, modified time) and other files such as attachments. Set recursive to list everything below it too (up to 5000 entries). Returns JSON.",
        writes: false,
        destructive: false,
        idempotent: true,
        schema: || {
            let mut props = serde_json::Map::new();
            props.insert("vault".into(), vault_prop());
            props.insert("folder".into(), json!({ "type": "string", "description": "Folder path inside the vault, like \"Projects\". Empty or left out: the vault's top level.", "default": "" }));
            props.insert("recursive".into(), json!({ "type": "boolean", "description": "Also list everything inside subfolders.", "default": false }));
            schema(props, &[])
        },
    },
    Tool {
        name: "read_note",
        title: "Read a note",
        description: "Read a note. Returns two text blocks: first JSON metadata (vault, path, title, folder, id, createdAt, updatedAt, pinned, size, modified, version), then the note's Markdown exactly as stored, without Quicknote's hidden metadata line. Pass `version` to update_note / edit_note to be sure you don't overwrite changes made since.",
        writes: false,
        destructive: false,
        idempotent: true,
        schema: || schema(note_props(), &[]),
    },
    Tool {
        name: "search_notes",
        title: "Search notes",
        description: "Full-text search, ignoring case. A note matches when its title or text contains every word of the query. Searches all shared vaults unless `vault` is given. Returns JSON: hits (most recently modified first) with vault, path, title and up to 3 matching lines (line number and text); `more` is true when the limit cut the list.",
        writes: false,
        destructive: false,
        idempotent: true,
        schema: || {
            let mut props = serde_json::Map::new();
            props.insert("query".into(), json!({ "type": "string", "description": "Words to find, like \"release checklist\"." }));
            props.insert("vault".into(), json!({ "type": "string", "description": "Only this vault (id or name). Left out: every shared vault." }));
            props.insert("folder".into(), json!({ "type": "string", "description": "Only notes inside this folder (and its subfolders)." }));
            props.insert("limit".into(), json!({ "type": "integer", "minimum": 1, "maximum": 100, "default": 20, "description": "Most notes to return." }));
            schema(props, &["query"])
        },
    },
    Tool {
        name: "get_links",
        title: "Get a note's links",
        description: "A note's [[wiki links]]: outgoing (each target as written and the path of the note it finds, or null when no note has that name) and backlinks (paths of notes that link to it). Returns JSON.",
        writes: false,
        destructive: false,
        idempotent: true,
        schema: || schema(note_props(), &[]),
    },
    Tool {
        name: "create_note",
        title: "Create a note",
        description: "Create a new note. The title becomes its file name (characters not allowed in file names are dropped; if the name is taken, a number is added: \"Plan 1\"), so don't repeat it as a heading unless you want one. Folders that don't exist are created. Link other notes with [[Title]] or [[Folder/Title]]. Returns JSON metadata of the new note, including its path and id.",
        writes: true,
        destructive: false,
        idempotent: false,
        schema: || {
            let mut props = serde_json::Map::new();
            props.insert("vault".into(), vault_prop());
            props.insert("folder".into(), json!({ "type": "string", "description": "Folder to create it in, like \"Projects/2025\". Empty or left out: the vault's top level.", "default": "" }));
            props.insert("title".into(), json!({ "type": "string", "description": "The note's title (its file name, without .md)." }));
            props.insert("content".into(), json!({ "type": "string", "description": "The note's Markdown.", "default": "" }));
            schema(props, &["title"])
        },
    },
    Tool {
        name: "update_note",
        title: "Replace a note's text",
        description: "Replace a note's whole Markdown with `content`. Its id, created time and pinned state are kept; its updated time becomes now. For small changes prefer edit_note. Returns JSON metadata with the new version.",
        writes: true,
        destructive: true,
        idempotent: true,
        schema: || {
            let props = with(note_props(), json!({
                "content": { "type": "string", "description": "The note's new Markdown (without the title, which is the file name)." },
                "expected_version": { "type": "string", "description": VERSION_PARAM }
            }));
            schema(props, &["content"])
        },
    },
    Tool {
        name: "edit_note",
        title: "Edit a note",
        description: "Change part of a note: exact find-and-replace edits (applied in order), and/or text to append or prepend. Each old_text must match the current text exactly (spaces and line breaks included) and only once, unless replace_all is set; otherwise nothing is written and the error says why. Returns JSON metadata with the new version.",
        writes: true,
        destructive: true,
        idempotent: false,
        schema: || {
            let props = with(note_props(), json!({
                "edits": {
                    "type": "array",
                    "description": "Replacements, applied one after another.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "old_text": { "type": "string", "description": "Exact text to find. Include enough around it to match once." },
                            "new_text": { "type": "string", "description": "What replaces it (empty deletes it)." },
                            "replace_all": { "type": "boolean", "default": false, "description": "Replace every match instead of requiring exactly one." }
                        },
                        "required": ["old_text", "new_text"],
                        "additionalProperties": false
                    }
                },
                "append": { "type": "string", "description": "Text to add at the end (on a new line)." },
                "prepend": { "type": "string", "description": "Text to add at the start (on its own line)." },
                "expected_version": { "type": "string", "description": VERSION_PARAM }
            }));
            schema(props, &[])
        },
    },
    Tool {
        name: "move_note",
        title: "Rename or move a note",
        description: "Rename a note (new title), move it to another folder, or both. [[Links]] to it in other notes are updated so they keep working, as when renaming in the app. A new title that's taken in the folder is an error; a note moved into a folder where its name is taken gets a number. Returns JSON: from, to and the notes whose links were updated.",
        writes: true,
        destructive: false,
        idempotent: false,
        schema: || {
            let props = with(note_props(), json!({
                "title": { "type": "string", "description": "New title (file name without .md). Left out: keep it." },
                "folder": { "type": "string", "description": "Folder to move it to (\"\" for the top level). Left out: keep it. Created if missing." }
            }));
            schema(props, &[])
        },
    },
    Tool {
        name: "delete_note",
        title: "Delete a note",
        description: "Delete a note: it's moved to the trash (the user can restore it), never erased at once. Links to it are left as they are. Returns JSON with its old path.",
        writes: true,
        destructive: true,
        idempotent: false,
        schema: || schema(note_props(), &[]),
    },
    Tool {
        name: CREATE_FOLDER,
        title: "Create a folder",
        description: "Create a folder (and any missing parents). Nothing happens if it already exists. Returns JSON with its path.",
        writes: true,
        destructive: false,
        idempotent: true,
        schema: || {
            let mut props = serde_json::Map::new();
            props.insert("vault".into(), vault_prop());
            props.insert("path".into(), json!({ "type": "string", "description": "Folder path, like \"Projects/2025\"." }));
            schema(props, &["path"])
        },
    },
    Tool {
        name: "move_folder",
        title: "Rename or move a folder",
        description: "Rename or move a folder with everything in it, to its new full path (\"Projects\" → \"Archive/Projects\" moves it, \"Projects\" → \"Work\" renames it). Links to the notes inside are updated. Fails if something already has that path. Returns JSON: from, to and the notes whose links were updated.",
        writes: true,
        destructive: false,
        idempotent: false,
        schema: || {
            let mut props = serde_json::Map::new();
            props.insert("vault".into(), vault_prop());
            props.insert("path".into(), json!({ "type": "string", "description": "The folder's current path." }));
            props.insert("to".into(), json!({ "type": "string", "description": "Its new full path." }));
            schema(props, &["path", "to"])
        },
    },
    Tool {
        name: "delete_folder",
        title: "Delete a folder",
        description: "Delete a folder and everything in it: moved to the trash (restorable), never erased at once. Returns JSON with its old path.",
        writes: true,
        destructive: true,
        idempotent: false,
        schema: || {
            let mut props = serde_json::Map::new();
            props.insert("vault".into(), vault_prop());
            props.insert("path".into(), json!({ "type": "string", "description": "The folder's path." }));
            schema(props, &["path"])
        },
    },
];

// The tools an agent may use (only the reading ones when read-only).
// Without `empty_folders`, none that makes a folder on its own.
pub fn definitions(read_only: bool, empty_folders: bool) -> Vec<Value> {
    TOOLS
        .iter()
        .filter(|tool| !(read_only && tool.writes) && (empty_folders || tool.name != CREATE_FOLDER))
        .map(|tool| {
            json!({
                "name": tool.name,
                "title": tool.title,
                "description": tool.description,
                "inputSchema": (tool.schema)(),
                "annotations": {
                    "title": tool.title,
                    "readOnlyHint": !tool.writes,
                    "destructiveHint": tool.destructive,
                    "idempotentHint": tool.idempotent,
                    "openWorldHint": false
                }
            })
        })
        .collect()
}

pub fn is_write(name: &str) -> bool {
    TOOLS.iter().any(|tool| tool.name == name && tool.writes)
}

// ---- Calls -----------------------------------------------------------------------------

fn text(value: impl Into<String>) -> Value {
    json!({ "type": "text", "text": value.into() })
}

fn json_result(value: Value) -> Value {
    json!({ "content": [text(serde_json::to_string_pretty(&value).unwrap_or_default())] })
}

fn error_result(message: &str) -> Value {
    json!({ "content": [text(message)], "isError": true })
}

fn parse<T: DeserializeOwned>(args: Value) -> Result<T, String> {
    let args = if args.is_null() { json!({}) } else { args };
    serde_json::from_value(args).map_err(|e| format!("Invalid arguments: {e}"))
}

impl Context {
    // A vault by id, or by name (ignoring case); the only one when left out.
    fn vault(&self, wanted: Option<&str>) -> Result<&dyn Notebook, String> {
        let names = || self.vaults.iter().map(|v| format!("“{}” ({})", v.name(), v.id())).collect::<Vec<_>>().join(", ");
        match wanted.map(str::trim).filter(|w| !w.is_empty()) {
            None if self.vaults.len() == 1 => Ok(self.vaults[0].as_ref()),
            None if self.vaults.is_empty() => Err("No vaults are shared".to_string()),
            None => Err(format!("Say which vault: {}", names())),
            Some(wanted) => {
                if let Some(vault) = self.vaults.iter().find(|v| v.id() == wanted) {
                    return Ok(vault.as_ref());
                }
                let named: Vec<&dyn Notebook> = self.vaults.iter().map(|v| v.as_ref()).filter(|v| v.name().to_lowercase() == wanted.to_lowercase()).collect();
                match named.as_slice() {
                    [one] => Ok(*one),
                    [] => Err(format!("No shared vault “{wanted}”. Shared: {}", names())),
                    _ => Err(format!("Several vaults are named “{wanted}”; use the id: {}", names())),
                }
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoteArgs {
    vault: Option<String>,
    path: Option<String>,
    id: Option<String>,
}

// The note's path, from `path` or `id`.
fn note_path(vault: &dyn Notebook, path: Option<&str>, id: Option<&str>) -> Result<String, String> {
    match (path.filter(|p| !p.trim().is_empty()), id.filter(|i| !i.trim().is_empty())) {
        (Some(path), _) => Ok(path.to_string()),
        (None, Some(id)) => vault.find_by_id(id.trim()),
        (None, None) => Err("Give the note's path or id".to_string()),
    }
}

fn read(vault: &dyn Notebook, args: &NoteArgs) -> Result<Note, String> {
    vault.read_note(&note_path(vault, args.path.as_deref(), args.id.as_deref())?)
}

fn changed(vault: &dyn Notebook, paths: Vec<String>, result: Value) -> ToolResult {
    Ok(Outcome { result, changed: vec![(vault.id().to_string(), paths)] })
}

fn unchanged(result: Value) -> ToolResult {
    Ok(Outcome { result, changed: Vec::new() })
}

pub fn call(ctx: &Context, name: &str, args: Value, now_ms: u64) -> Result<Outcome, CallError> {
    let Some(tool) = TOOLS.iter().find(|tool| tool.name == name) else {
        return Err(CallError::UnknownTool(name.to_string()));
    };
    if (ctx.read_only && tool.writes) || (!ctx.empty_folders && tool.name == CREATE_FOLDER) {
        // Not listed then; refused here too.
        return Err(CallError::UnknownTool(name.to_string()));
    }
    let outcome = match name {
        "list_vaults" => list_vaults(ctx, args),
        "list_folder" => list_folder(ctx, args),
        "read_note" => read_note(ctx, args),
        "search_notes" => search_notes(ctx, args),
        "get_links" => get_links(ctx, args),
        "create_note" => create_note(ctx, args, now_ms),
        "update_note" => update_note(ctx, args, now_ms),
        "edit_note" => edit_note(ctx, args, now_ms),
        "move_note" => move_note(ctx, args),
        "delete_note" => delete(ctx, args, true),
        CREATE_FOLDER => create_folder(ctx, args),
        "move_folder" => move_folder(ctx, args),
        "delete_folder" => delete(ctx, args, false),
        _ => return Err(CallError::UnknownTool(name.to_string())),
    };
    Ok(outcome.unwrap_or_else(|message| Outcome { result: error_result(&message), changed: Vec::new() }))
}

fn list_vaults(ctx: &Context, args: Value) -> ToolResult {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Args {}
    let _: Args = parse(args)?;
    let vaults: Vec<Value> = ctx.vaults.iter().map(|v| json!({ "id": v.id(), "name": v.name() })).collect();
    unchanged(json_result(json!({ "vaults": vaults, "readOnly": ctx.read_only })))
}

fn list_folder(ctx: &Context, args: Value) -> ToolResult {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Args {
        vault: Option<String>,
        #[serde(default)]
        folder: String,
        #[serde(default)]
        recursive: bool,
    }
    let args: Args = parse(args)?;
    let vault = ctx.vault(args.vault.as_deref())?;
    let listing = vault.list(&args.folder, args.recursive)?;
    unchanged(json_result(serde_json::to_value(listing).map_err(|e| e.to_string())?))
}

fn read_note(ctx: &Context, args: Value) -> ToolResult {
    let args: NoteArgs = parse(args)?;
    let vault = ctx.vault(args.vault.as_deref())?;
    let note = read(vault, &args)?;
    let meta = serde_json::to_string_pretty(&note.summary(vault.id())).unwrap_or_default();
    unchanged(json!({ "content": [text(meta), text(note.file.body.clone())] }))
}

// Every word is looked for in every note (and line), so there are few.
const MAX_TERMS: usize = 32;

fn search_notes(ctx: &Context, args: Value) -> ToolResult {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Args {
        query: String,
        vault: Option<String>,
        #[serde(default)]
        folder: String,
        limit: Option<usize>,
    }
    let args: Args = parse(args)?;
    let terms: Vec<String> = args.query.split_whitespace().map(str::to_lowercase).collect();
    if terms.is_empty() {
        return Err("The query is empty".to_string());
    }
    if terms.len() > MAX_TERMS {
        return Err(format!("At most {MAX_TERMS} words at once"));
    }
    let limit = args.limit.unwrap_or(20).clamp(1, 100);
    let vaults: Vec<&dyn Notebook> = match args.vault.as_deref() {
        Some(wanted) => vec![ctx.vault(Some(wanted))?],
        None => ctx.vaults.iter().map(|vault| vault.as_ref()).collect(),
    };
    let mut hits = Vec::new();
    let mut more = false;
    for vault in vaults {
        more |= vault.search(&terms, &args.folder, limit, &mut hits)?;
    }
    unchanged(json_result(json!({ "hits": hits, "more": more })))
}

fn get_links(ctx: &Context, args: Value) -> ToolResult {
    let args: NoteArgs = parse(args)?;
    let vault = ctx.vault(args.vault.as_deref())?;
    let path = note_path(vault, args.path.as_deref(), args.id.as_deref())?;
    let found = vault.note_links(&path)?;
    unchanged(json_result(serde_json::to_value(found).map_err(|e| e.to_string())?))
}

fn create_note(ctx: &Context, args: Value, now_ms: u64) -> ToolResult {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Args {
        vault: Option<String>,
        #[serde(default)]
        folder: String,
        title: String,
        #[serde(default)]
        content: String,
    }
    let args: Args = parse(args)?;
    let vault = ctx.vault(args.vault.as_deref())?;
    if args.title.trim().is_empty() {
        return Err("Give the note a title".to_string());
    }
    let note = vault.create_note(&args.folder, &args.title, &normalize(&args.content), now_ms)?;
    changed(vault, vec![note.path.clone()], json_result(note.summary(vault.id())))
}

fn update_note(ctx: &Context, args: Value, now_ms: u64) -> ToolResult {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Args {
        vault: Option<String>,
        path: Option<String>,
        id: Option<String>,
        content: String,
        expected_version: Option<String>,
    }
    let args: Args = parse(args)?;
    let vault = ctx.vault(args.vault.as_deref())?;
    let note = vault.read_note(&note_path(vault, args.path.as_deref(), args.id.as_deref())?)?;
    let written = vault.write_body(&note, &normalize(&args.content), args.expected_version.as_deref(), now_ms)?;
    changed(vault, vec![written.path.clone()], json_result(written.summary(vault.id())))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Replace {
    old_text: String,
    new_text: String,
    #[serde(default)]
    replace_all: bool,
}

const MAX_EDITS: usize = 100;

// `body` with the edits applied, or why they can't be.
fn apply_edits(body: &str, edits: &[Replace], append: Option<&str>, prepend: Option<&str>) -> Result<String, String> {
    if edits.is_empty() && append.is_none() && prepend.is_none() {
        return Err("Give edits, append or prepend".to_string());
    }
    if edits.len() > MAX_EDITS {
        return Err(format!("At most {MAX_EDITS} edits at once"));
    }
    let mut out = body.to_string();
    for (n, edit) in edits.iter().enumerate() {
        let old = normalize(&edit.old_text);
        let new = normalize(&edit.new_text);
        if old.is_empty() {
            return Err(format!("Edit {}: old_text is empty", n + 1));
        }
        let count = out.matches(old.as_str()).count();
        // Checked before replacing: a few replace_all edits that each
        // multiply the text would otherwise need more memory than there is.
        let len = out.len() - count * old.len() + count.saturating_mul(new.len());
        if count > 0 && len > MAX_NOTE_BYTES {
            return Err(format!("Edit {}: the note would be larger than {} MiB", n + 1, MAX_NOTE_BYTES / 1024 / 1024));
        }
        out = match count {
            0 => return Err(format!("Edit {}: old_text wasn't found. Read the note again and copy the text exactly.", n + 1)),
            1 => out.replacen(old.as_str(), &new, 1),
            _ if edit.replace_all => out.replace(old.as_str(), &new),
            _ => return Err(format!("Edit {}: old_text matches {count} places. Include more of the text around it, or set replace_all.", n + 1)),
        };
    }
    if let Some(prepend) = prepend.map(normalize).filter(|p| !p.is_empty()) {
        let gap = if prepend.ends_with('\n') || out.is_empty() { "" } else { "\n" };
        out = format!("{prepend}{gap}{out}");
    }
    if let Some(append) = append.map(normalize).filter(|a| !a.is_empty()) {
        let gap = if out.is_empty() || out.ends_with('\n') { "" } else { "\n" };
        out = format!("{out}{gap}{append}");
    }
    Ok(out)
}

fn edit_note(ctx: &Context, args: Value, now_ms: u64) -> ToolResult {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Args {
        vault: Option<String>,
        path: Option<String>,
        id: Option<String>,
        #[serde(default)]
        edits: Vec<Replace>,
        append: Option<String>,
        prepend: Option<String>,
        expected_version: Option<String>,
    }
    let args: Args = parse(args)?;
    let vault = ctx.vault(args.vault.as_deref())?;
    let note = vault.read_note(&note_path(vault, args.path.as_deref(), args.id.as_deref())?)?;
    let body = apply_edits(&note.file.body, &args.edits, args.append.as_deref(), args.prepend.as_deref())?;
    let written = vault.write_body(&note, &body, args.expected_version.as_deref(), now_ms)?;
    changed(vault, vec![written.path.clone()], json_result(written.summary(vault.id())))
}

fn move_note(ctx: &Context, args: Value) -> ToolResult {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Args {
        vault: Option<String>,
        path: Option<String>,
        id: Option<String>,
        title: Option<String>,
        folder: Option<String>,
    }
    let args: Args = parse(args)?;
    let vault = ctx.vault(args.vault.as_deref())?;
    if args.title.is_none() && args.folder.is_none() {
        return Err("Give a new title, a folder, or both".to_string());
    }
    let path = note_path(vault, args.path.as_deref(), args.id.as_deref())?;
    let moved = vault.move_note(&path, args.folder.as_deref(), args.title.as_deref())?;
    let mut paths = vec![moved.from.clone(), moved.to.clone()];
    paths.extend(moved.relinked.iter().cloned());
    changed(vault, paths, json_result(serde_json::to_value(&moved).map_err(|e| e.to_string())?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FolderArgs {
    vault: Option<String>,
    path: String,
}

fn create_folder(ctx: &Context, args: Value) -> ToolResult {
    let args: FolderArgs = parse(args)?;
    let vault = ctx.vault(args.vault.as_deref())?;
    let (path, created) = vault.create_folder(&args.path)?;
    let result = json_result(json!({ "path": path, "created": created }));
    if created { changed(vault, vec![path], result) } else { unchanged(result) }
}

fn move_folder(ctx: &Context, args: Value) -> ToolResult {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Args {
        vault: Option<String>,
        path: String,
        to: String,
    }
    let args: Args = parse(args)?;
    let vault = ctx.vault(args.vault.as_deref())?;
    let moved = vault.move_folder(&args.path, &args.to)?;
    let mut paths = vec![moved.from.clone(), moved.to.clone()];
    paths.extend(moved.relinked.iter().cloned());
    changed(vault, paths, json_result(serde_json::to_value(&moved).map_err(|e| e.to_string())?))
}

fn delete(ctx: &Context, args: Value, note: bool) -> ToolResult {
    let (vault, path) = if note {
        let args: NoteArgs = parse(args)?;
        let vault = ctx.vault(args.vault.as_deref())?;
        (vault, note_path(vault, args.path.as_deref(), args.id.as_deref())?)
    } else {
        let args: FolderArgs = parse(args)?;
        (ctx.vault(args.vault.as_deref())?, args.path)
    };
    let (path, trashed) = vault.trash(&path, note)?;
    changed(vault, vec![path.clone()], json_result(json!({ "deleted": path, "trash": trashed })))
}

// ---- Resources: every note, as `quicknote://<vault id>/<path>` -------------------------

const RESOURCE_PAGE: usize = 200;
pub const RESOURCE_NOT_FOUND: i64 = -32002;

fn encode_segment(segment: &str) -> String {
    segment
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

pub fn note_uri(vault: &str, path: &str) -> String {
    let encoded: Vec<String> = path.split('/').map(encode_segment).collect();
    format!("quicknote://{}/{}", encode_segment(vault), encoded.join("/"))
}

fn parse_uri(uri: &str) -> Option<(String, String)> {
    let rest = uri.strip_prefix("quicknote://")?;
    let (vault, path) = rest.split_once('/')?;
    let path = path.split('/').map(percent_decode).collect::<Vec<_>>().join("/");
    Some((percent_decode(vault), path))
}

pub fn resource_templates() -> Value {
    json!({ "resourceTemplates": [{
        "uriTemplate": "quicknote://{vault}/{+path}",
        "name": "note",
        "title": "Quicknote note",
        "description": "A note by vault id and path, like quicknote://v18f2c/Projects/Roadmap.md",
        "mimeType": "text/markdown"
    }] })
}

// One page of every note in the shared vaults; the cursor is where the next
// page starts.
pub fn list_resources(ctx: &Context, cursor: Option<&str>) -> Result<Value, String> {
    let start = match cursor {
        Some(cursor) => cursor.parse::<usize>().map_err(|_| "Invalid cursor".to_string())?,
        None => 0,
    };
    let mut all = Vec::new();
    for vault in &ctx.vaults {
        let mut notes = vault.all_notes();
        notes.sort_by_key(|entry| entry.path.to_lowercase());
        all.extend(notes.into_iter().map(|entry| (vault, entry)));
    }
    let page: Vec<Value> = all
        .iter()
        .skip(start)
        .take(RESOURCE_PAGE)
        .map(|(vault, entry)| {
            json!({
                "uri": note_uri(vault.id(), &entry.path),
                "name": entry.path,
                "title": format!("{} — {}", super::links::strip_md(&entry.path), vault.name()),
                "mimeType": "text/markdown",
                "size": entry.size
            })
        })
        .collect();
    let mut result = json!({ "resources": page });
    let next = start.saturating_add(RESOURCE_PAGE);
    if next < all.len() {
        result["nextCursor"] = json!(next.to_string());
    }
    Ok(result)
}

pub fn read_resource(ctx: &Context, uri: &str) -> Option<Value> {
    let (vault_id, path) = parse_uri(uri)?;
    let vault = ctx.vaults.iter().find(|v| v.id() == vault_id)?;
    let note = vault.read_note(&path).ok()?;
    Some(json!({ "contents": [{
        "uri": note_uri(vault.id(), &note.path),
        "mimeType": "text/markdown",
        "text": note.file.body
    }] }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edit(old: &str, new: &str, all: bool) -> Replace {
        Replace { old_text: old.into(), new_text: new.into(), replace_all: all }
    }

    #[test]
    fn edits_need_one_exact_match() {
        assert_eq!(apply_edits("a b a", &[edit("b", "c", false)], None, None).unwrap(), "a c a");
        assert!(apply_edits("a b a", &[edit("a", "c", false)], None, None).unwrap_err().contains("2 places"));
        assert_eq!(apply_edits("a b a", &[edit("a", "c", true)], None, None).unwrap(), "c b c");
        assert!(apply_edits("a", &[edit("x", "y", false)], None, None).is_err());
        assert!(apply_edits("a", &[edit("", "y", false)], None, None).is_err());
        assert!(apply_edits("a", &[], None, None).is_err());
        // In order, and line endings normalized.
        assert_eq!(apply_edits("x\ny", &[edit("x\r\ny", "z", false), edit("z", "w", false)], None, None).unwrap(), "w");
    }

    #[test]
    fn edits_cant_blow_a_note_up() {
        // 1 → 1000 → a million → a billion bytes (and on): refused before
        // the text is built, not after.
        let wide = "a".repeat(1000);
        let edits = [edit("a", &wide, false), edit("a", &wide, true), edit("a", &wide, true), edit("a", &wide, true)];
        let started = std::time::Instant::now();
        let error = apply_edits("a", &edits, None, None).unwrap_err();
        assert!(error.starts_with("Edit 3: the note would be larger"), "{error}");
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
        // Shrinking is fine however large the count.
        assert_eq!(apply_edits(&"ab".repeat(1000), &[edit("ab", "", true)], Some("x"), None).unwrap(), "x");
    }

    #[test]
    fn cursors_past_the_end_are_empty() {
        let ctx = Context { vaults: Vec::new(), read_only: true, empty_folders: true };
        let page = list_resources(&ctx, Some(&usize::MAX.to_string())).unwrap();
        assert_eq!(page, json!({ "resources": [] }));
    }

    #[test]
    fn searches_take_few_words() {
        let ctx = Context { vaults: Vec::new(), read_only: true, empty_folders: true };
        let outcome = search_notes(&ctx, json!({ "query": "a ".repeat(MAX_TERMS + 1) }));
        assert!(outcome.err().unwrap().starts_with("At most"));
    }

    #[test]
    fn append_and_prepend_keep_lines_apart() {
        assert_eq!(apply_edits("body", &[], Some("end"), Some("start")).unwrap(), "start\nbody\nend");
        assert_eq!(apply_edits("body\n", &[], Some("end\n"), None).unwrap(), "body\nend\n");
        assert_eq!(apply_edits("", &[], Some("only"), None).unwrap(), "only");
    }

    #[test]
    fn uris_round_trip() {
        let uri = note_uri("v1", "Projects/Q3 plan #1.md");
        assert_eq!(uri, "quicknote://v1/Projects/Q3%20plan%20%231.md");
        assert_eq!(parse_uri(&uri), Some(("v1".into(), "Projects/Q3 plan #1.md".into())));
        assert_eq!(parse_uri("file:///etc/passwd"), None);
    }

    #[test]
    fn read_only_hides_writes() {
        let all = definitions(false, true);
        let read = definitions(true, true);
        assert_eq!(all.len(), TOOLS.len());
        assert!(read.iter().all(|tool| tool["annotations"]["readOnlyHint"] == true));
        assert_eq!(read.len(), 5);
        assert!(definitions(false, false).iter().all(|tool| tool["name"] != CREATE_FOLDER));
        let ctx = Context { vaults: Vec::new(), read_only: true, empty_folders: true };
        assert!(matches!(call(&ctx, "delete_note", json!({ "path": "x" }), 0), Err(CallError::UnknownTool(_))));
        assert!(matches!(call(&ctx, "nope", json!({}), 0), Err(CallError::UnknownTool(_))));
    }
}
