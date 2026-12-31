# Agents: Quicknote's MCP server

Quicknote can run a small [Model Context Protocol](https://modelcontextprotocol.io) server, so AI
agents (Claude Code, Claude Desktop, Cursor, any MCP client) can list, read, search, write,
rename, move and delete your notes and folders. The open app shows every change at once.

It is **off** until you turn it on. It runs inside the app, only while the app is open. A sync server
with the web app, as on an [Umbrel](umbrel.md), has the same MCP server of its own, which is always
there: see [On a sync server](#on-a-sync-server).

## Turn it on

1. Open Settings (`Ctrl+,`) → **Agents**.
2. Turn on **MCP server**. The badge says **Running** when it listens.
3. Copy the setup under **Connect** into your client (it contains your access key).

| Setting | What it does |
| --- | --- |
| Port | Where the server listens, on `127.0.0.1` only (default `7820`). |
| Access key | A random 256-bit key every request must carry. **Show**, **Copy**, or make a **New key** (the old one stops working at once). |
| Vaults | **All vaults**, or only the **Chosen** ones. Vaults that aren't shared are invisible to agents. |
| Read-only | Agents can list, read and search, but not change anything. The writing tools aren't even offered. |
| Key in URL | Also accept the key as the last part of the address (`…/mcp/<key>`), for clients that can't send headers. Off by default; see [Security](#security). |
| Public URL | Your tunnel's address, used only to fill in the setups under **Connect**. |

The settings are kept in `mcp.json` in Quicknote's config folder (readable only by you), never in
the browser storage of the app's window.

## Agents on this computer

No tunnel needed. With the server running:

```bash
claude mcp add --transport http quicknote http://127.0.0.1:7820/mcp \
  --header "Authorization: Bearer <your key>"
```

## Agents elsewhere (cloud environments, other machines)

The server only listens on `127.0.0.1`. To reach it from outside, put an **HTTPS tunnel** in front
of it. Never forward the port directly or bind it to your network.

### Tailscale Funnel

```bash
tailscale funnel 7820          # or: tailscale funnel --bg 7820
```

Tailscale prints an address like `https://studio.tail4b2c.ts.net`. Put it in **Public URL**; the
endpoint is `https://studio.tail4b2c.ts.net/mcp`. (Use `tailscale serve 7820` instead to reach it
only from your own tailnet.)

### cloudflared

```bash
cloudflared tunnel --url http://127.0.0.1:7820
```

It prints an address like `https://words-words.trycloudflare.com` (a new one each time; a named
Cloudflare tunnel keeps one). Put it in **Public URL**.

### Claude Code

```bash
claude mcp add --transport http quicknote https://studio.tail4b2c.ts.net/mcp \
  --header "Authorization: Bearer <your key>"
```

For **Claude Code cloud environments** (Claude Code on the web), add the server to the repository's
`.mcp.json` without the key in it, and give the key to the environment as a secret environment
variable named `QUICKNOTE_MCP_KEY`:

```json
{
  "mcpServers": {
    "quicknote": {
      "type": "http",
      "url": "https://studio.tail4b2c.ts.net/mcp",
      "headers": { "Authorization": "Bearer ${QUICKNOTE_MCP_KEY}" }
    }
  }
}
```

If the environment limits network access, allow your tunnel's domain (`*.ts.net`,
`*.trycloudflare.com` or your own).

### Other clients

Most clients read the same `mcpServers` entry (the **JSON** setup under **Connect**). A client
that can't send headers can use **Key in URL** and the address `https://…/mcp/<your key>`.

## On a sync server

Where Quicknote runs in the browser (on an [Umbrel](umbrel.md), or a sync server started with `--web`),
agents connect to that server at `/mcp`, on the web app's own address. Turn it on in the web app's
Settings → **Agents**; the setup under **Connect** has the right address already. There is no port or
public URL to set.

The tools, the key and the choices (vaults, read-only, key in URL) are the same, with these differences:

- Agents work on the vaults kept on the server. Their changes reach the browsers and every device that
  syncs, like anyone else's.
- Deleted notes don't go to a `.trash` folder: the server keeps them for its retention period (60 days
  unless set otherwise), and the web app brings them back under Settings → Vaults. Devices that sync
  still move their copy to their own `.trash`.
- The server listens where you let it, not only on `127.0.0.1`. The key is what protects your notes,
  so use `https://` on networks you don't trust.

## Tools

| Tool | What it does |
| --- | --- |
| `list_vaults` | The shared vaults (id, name), and whether the server is read-only. |
| `list_folder` | A folder's subfolders, notes (title, size, modified time) and other files; `recursive` for everything below. |
| `read_note` | A note by path or id: its metadata (id, times, `version`, …) and its Markdown. |
| `search_notes` | Full-text search, ignoring case; every word must match. Returns matching lines. |
| `get_links` | A note's outgoing `[[links]]` (and what they find) and its backlinks. |
| `create_note` | A new note in a folder; the title becomes the file name (numbered if taken). |
| `update_note` | Replace a note's whole text. |
| `edit_note` | Exact find-and-replace edits (each must match once, or `replace_all`), append, prepend. |
| `move_note` | Rename and/or move a note; `[[links]]` to it are updated, as in the app. |
| `delete_note` | Move a note to the vault's `.trash`. |
| `create_folder` | Create a folder (and its parents). |
| `move_folder` | Rename or move a folder; links to the notes inside are updated. |
| `delete_folder` | Move a folder and everything in it to the vault's `.trash`. |

`update_note` and `edit_note` take the `version` that `read_note` returned as `expected_version`:
if the note changed since (you edited it in the app meanwhile), nothing is written and the agent is
told to read it again.

Every note is also a **resource**, `quicknote://<vault id>/<path>`, for clients that browse
resources.

Notes written by agents are ordinary Quicknote notes: a `.md` file whose first line is Quicknote's
metadata comment (a new `n-…` id, created and updated times). Only `.md` files are ever written.

## Security

- **Local only.** The server binds `127.0.0.1`; a tunnel on the same computer is the only way in.
  Use an HTTPS tunnel, so the key never travels in the clear.
- **Access key.** Every request needs `Authorization: Bearer <key>`. The key is 256 random bits,
  compared in constant time. Treat it like a password; make a new one if it leaks.
- **Key in URL** puts the key into addresses, which end up in logs and histories (the tunnel's,
  the client's). Leave it off unless a client needs it.
- **Lockouts.** Ten wrong keys from one address within ten minutes lock that address out for a
  minute, doubling each time up to an hour. Requests with the right key are never locked out,
  and are capped (about 20 a second) apart from requests without it, so a stranger can't lock
  your agents out or crowd them out by sending wrong keys, whatever address they claim.
- **No browsers.** Requests carrying an `Origin` header (web pages) are refused, which stops DNS
  rebinding attacks; there are no CORS headers.
- **Limits.** Requests up to 4 MiB, notes up to 2 MiB; slow or idle connections are dropped, and
  a request without the key closes its connection.
- **Inside the vault.** Paths can't use `..`, absolute paths, symlinks, hidden folders or
  `.trash` (by any name the file system knows them by). Errors show vault paths, never where the
  vault is on disk.
- **Unshared vaults stay unshared**, even one whose folder is inside a shared vault's folder:
  agents can't list, read, search or change it, nor move or delete a folder holding it.
- **Nothing is erased.** Deletes move to the vault's `.trash`, where you can restore them.
- **Read-only** is enforced by the server, not just hidden from the client.
- Nothing about requests (keys, note contents) is logged.

## Protocol

MCP over the Streamable HTTP transport (spec revisions 2025-03-26 to 2025-11-25): JSON-RPC 2.0 via
`POST /mcp`, answered with `application/json`. There are no sessions or event streams, so
`GET /mcp` answers `405`. Batches are accepted for clients on 2025-03-26.
