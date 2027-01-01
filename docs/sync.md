# Sync: your notes on every device, through your own server

Quicknote can keep a vault the same on several devices. Your notes go only to a sync server
**you** run: on a home server, a VPS, a Raspberry Pi, or inside Quicknote on one of your
computers. Devices reach it through a tunnel such as Tailscale Funnel or cloudflared.

Sync is **off** until you set it up.

- Changes sync a moment after you save, and arrive on the other devices within seconds.
- Offline, you keep working. When the device is back, changes from both sides are merged.
- Two edits to a note merge on their own, down to different words of the same line. Only edits
  to the *same words* become a **conflict** that you settle in a resolver; nothing is lost
  meanwhile.
- Changes also arrive in a note while you're typing in it.

## 1. Run a server

You need one server for all your devices. Pick one way:

### Inside Quicknote (simplest)

On the computer that is on most often: Settings (`Ctrl+,`) → **Sync** → **Host a sync server on
this device**. It runs while Quicknote is open, keeps its data in Quicknote's app data folder,
and shows its **access key**. Press **Use this server** so this computer syncs through it too.

### On an Umbrel

Install the Quicknote app, which has the server, Quicknote in the browser and an MCP server for
agents: see [Quicknote on an Umbrel](umbrel.md). Its Settings → **Sync** shows the address and key to
enter on your devices.

### On its own

Download `quicknote-sync-server` for your system from the
[releases](https://github.com/l12-krts/quicknote/releases) (or build it: `cargo build --release
--manifest-path server/Cargo.toml`), then:

```bash
quicknote-sync-server --data ~/quicknote-sync
```

On the first run it creates an access key, saves it in `~/quicknote-sync/access-key` and prints
it once. Keep it: every device needs it. (Or set your own, at least 16 characters, with the
`QUICKNOTE_SYNC_KEY` environment variable.)

| Option | Default | What it does |
| --- | --- | --- |
| `--data <dir>` | (required) | Where vaults are kept. |
| `--port <n>` | `8787` | Port to listen on. |
| `--bind <ip>` | `127.0.0.1` | Address to listen on. Keep `127.0.0.1` behind a tunnel; `0.0.0.0` for your network. |
| `--max-file-mb <n>` | `100` | Larger files aren't synced (they stay on the device). |
| `--retention-days <n>` | `60` | How long replaced versions are kept, so devices that were away can still merge. |
| `--trust-proxy` | off | Take client addresses from `X-Forwarded-For` from any peer (a reverse proxy on another machine). |
| `--web <dir>` | off | Also serve the web app in `<dir>`, and agents at `/mcp`. It asks for no key: only behind a login, see [Quicknote on an Umbrel](umbrel.md#without-an-umbrel). |

To keep it running, use your system's service manager (systemd, launchd, a Windows service) or
Docker.

### With Docker

```bash
docker build -t quicknote-sync -f server/Dockerfile .
docker run -d --name quicknote-sync --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v quicknote-sync:/data quicknote-sync
docker logs quicknote-sync      # shows the access key on the first run
```

## 2. Reach it from your devices

The server speaks plain HTTP and listens on `127.0.0.1`. Put an **HTTPS tunnel** in front of it;
don't forward the port directly to the internet.

### Tailscale Funnel

```bash
tailscale funnel 8787          # or, in the background: tailscale funnel --bg 8787
```

Tailscale prints an address like `https://homeserver.tail4b2c.ts.net`: that's your **server
address**. To reach it only from your own tailnet (no public address), use
`tailscale serve 8787` instead.

### cloudflared

```bash
cloudflared tunnel --url http://127.0.0.1:8787
```

It prints an address like `https://words-words.trycloudflare.com` (a new one each time; a named
Cloudflare tunnel keeps the same one).

On your own network you can also skip the tunnel: run the server with `--bind 0.0.0.0` (or
choose **Local network** when hosting inside Quicknote) and use `http://<its IP>:8787`. Quicknote
warns when an address isn't encrypted and isn't on a private network. Some systems' web views
refuse plain `http://` to other machines from the app; if **Test connection** can't reach a
server that a browser can, use an HTTPS address (`tailscale serve 8787` gives one inside your
tailnet).

## 3. Connect each device

1. Settings → **Sync** → turn on **Sync notes**.
2. Enter the **server address** and **access key**, then **Test connection**.
3. Give **this device** a name; it's shown on the others (in conflicts and conflict copies).
4. Under **Vaults**, press **Sync…** next to a vault:
   - on the first device: **New vault on the server**;
   - on the others: the server vault to sync with.

   On a new device without notes yet, **Download…** picks a server vault and a folder for it.

Linking a vault that already has notes to a server vault that has some too keeps everything:
files only one side has are copied to the other, identical files are left as they are, and files
that differ become conflicts.

The status cloud in the files column (next to Settings) shows how it's going: **Synced**,
**Syncing…**, **Offline** (changes wait and go when the server is reachable again), files that
couldn't be synced yet, or an error. Its menu syncs now and opens conflicts.

## Conflicts

When two devices change the same words of a note before they've seen each other's change, the
device that syncs second gets a conflict. Its own text stays in the note (keep writing if you
like), the other version is kept aside, and the note isn't sent until you choose. The status
cloud shows a count; open **Resolve…** to see both side by side and pick:

- **Keep this device's** or **Keep other's**;
- **Keep both**: the other version is saved beside it as "Title (conflict)";
- **Edit merged**: start from both versions between conflict markers and write the result.

Everything else is decided for you, never by throwing something away:

| Both devices… | Result |
| --- | --- |
| edited different lines of a note, or different words of a line | merged |
| added text at the same place | both kept, one after the other |
| made the same edit | nothing to do |
| changed an attachment (image, PDF…) | both kept: yours as "name (conflict *device* *date*).ext" |
| one edited, the other deleted | the edit wins; the note comes back |
| one renamed or moved a note, the other edited it | the edit goes to the new name |
| renamed the same note differently | one note, under the name that reached the server first |
| created different notes with the same name | both kept, the second numbered |

A note's metadata line (dates, pinned) is merged on its own, so two edits never conflict just
because both changed the "last edited" time.

Deleted files go to the vault's `.trash` folder on every device, never straight to nothing.

### When most of a vault disappears

If more than half of a vault's files (at least five), or all of them, are suddenly gone from a
device, that's more often a drive that isn't connected than a wish. Quicknote then holds those
deletes and shows **deletes on hold**; everything else keeps syncing. **Review** asks what you
meant: **Bring them back** downloads the files again, **Delete everywhere** deletes them on your
other devices too. Files and folders Quicknote can't read at the moment never count as deleted.

## What syncs

Every file of the vault: notes, attachments, the vault icon. Not synced: the `.trash` folder,
hidden files and folders (names starting with `.`), Quicknote's temporary `*.qn-tmp` files,
system clutter (`.DS_Store`, `Thumbs.db`, `desktop.ini`), Office lock files (`~$…`), and files the
other systems couldn't hold (names with `<>:"|?*`, Windows device names like `CON`, names ending
in a dot or space; the status shows how many were skipped). Letter case and Unicode
normalization don't make two files different, as on Windows and macOS.

A file attached to a note gets a name that syncs: `~$Report.docx` becomes `_~$Report.docx`, and a
name that's too long is shortened before its extension.

## Security

- **One access key** for the whole server: 256 random bits unless you set your own. Every request
  but `/v1/health` must carry it (`Authorization: Bearer …`). It's compared in constant time.
- **Wrong keys are rate-limited**: after 10 failures in 10 minutes from one address, that address
  waits. Behind a tunnel on the same machine, the address comes from the tunnel's
  `X-Forwarded-For` / `CF-Connecting-IP` header.
- **Use HTTPS** (a tunnel) for anything outside your own network: the key and your notes travel
  in every request.
- **Paths are checked** on the server and in the app; the server never uses a path to touch its
  own disk (contents are stored by their SHA-256) and checks every upload against its hash.
  Downloads are checked against their hash too.
- **Limits**: file size (`--max-file-mb`), request timeouts, a connection cap.
- The server keeps your notes unencrypted in its data folder; protect that folder (and its
  backups) like the notes themselves. The key is stored in `access-key` there (readable only by
  its owner) and, on each device, in `sync.json` in Quicknote's config folder.

To change the key, stop the server, delete `access-key` (or set a new `QUICKNOTE_SYNC_KEY`), start
it, and enter the new key on each device.

## How it works

The server keeps, per vault, one record per file (path, SHA-256 of its content, size, the device
that wrote it) and the contents by hash. Every change increments the vault's sequence number;
devices ask "what changed since N" and wait for news with a long-poll. A device writes a file
by naming the version it last saw; if someone else got there first, the server refuses and the
device merges first. Each device remembers, per file, the version it last agreed on with the
server: that's the common ancestor for a three-way merge. Replaced versions stay on the server
for the retention period so a device that was away can still fetch them.

What keeps it right when things go wrong:

- **An answer gets lost** (the connection drops after an upload arrived): the device remembers what
  it sent and recognizes it on the server later, instead of merging with itself.
- **The server is restored from a backup**: it starts a new *epoch* each time it opens its data, and
  devices say which one they last saw. If the histories went apart, the device compares everything
  again, and sends back what the backup didn't have.
- **A rename is one step** on the server, so no device sees the note missing or twice.
- **Contents are on disk before they're announced**, on the server and in the app, so a power cut
  leaves the old file or the new one.

To back up the server, stop it and copy its data folder.

API (all under `/v1`, JSON, `Authorization: Bearer <key>`):

| Request | Does |
| --- | --- |
| `GET /v1/health` | `{service: "quicknote-sync"}`, no key needed |
| `GET /v1/info` | limits |
| `GET /v1/vaults`, `POST /v1/vaults {name}` | list / create vaults |
| `GET /v1/vaults/{id}/changes?since=N&wait=S&epoch=E` | records changed after N; waits up to S (≤ 25) seconds for one. With the `epoch` of the last answer, `reset` says that the server's history is no longer the one the device knew |
| `GET /v1/vaults/{id}/versions?path=…&since=REV` | the versions a file had after REV (within the retention period) |
| `PUT /v1/vaults/{id}/files?path=…&base=REV&hash=…` | write a file (body: its content); 409 with the current record when `base` isn't current. `from=…&fromBase=REV` renames that file in the same step |
| `DELETE /v1/vaults/{id}/files?path=…&base=REV` | delete (a tombstone); same rule |
| `GET /v1/blobs/{sha256}` | a content |

## Troubleshooting

- **Can't reach the server**: is it running, and the tunnel too? Open
  `https://<address>/v1/health` in a browser: it should say `quicknote-sync`.
- **Wrong access key**: copy it again from the server (its `access-key` file, or Settings → Sync
  on the hosting device).
- **Too many wrong keys**: wait ten minutes.
- **Port in use** (hosting in Quicknote): choose another port, and point the tunnel at it.
