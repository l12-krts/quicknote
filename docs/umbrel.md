# Quicknote on an Umbrel

One app on your [Umbrel](https://umbrel.com) gives you:

- **Quicknote in the browser**, with a layout of its own for phones;
- a **sync server** for Quicknote on your computers;
- an **MCP server**, so AI agents such as Claude Code can use your notes.

All three work on the same vaults. The app is one shared space: everyone who can open it sees and
changes the same notes.

![The web app on a phone: recent notes, a note and the tasks of all notes](screenshots/web-phone.png)

## Install

1. On your Umbrel, open the **App Store**, then the **⋯** menu → **Community App Stores**.
2. Add `https://github.com/l12-krts/krts-umbrel-app-store`.
3. Open the store and install **Quicknote**.

Open it from the Umbrel's home screen, or at `http://umbrel.local:7825`. The browser asks for your
Umbrel login, nothing else. The first visit makes your first vault.

## In the browser

On a computer you get the whole Quicknote window. On a phone there are five buttons at the bottom:
**Notes**, **Today** (the day's note), a new note, **Tasks** (from all notes) and **Settings**. While
you write, a bar above the keyboard has headings, lists, tasks, formatting and undo.

- To keep it on a phone's home screen, use **Add to Home Screen** in the browser's share or main menu.
- Changes are saved as you type, and show up in other open windows and devices within seconds.
- It needs the server: without a connection you can't open other notes. What you were typing is kept
  in the open page and saved when the connection is back, so leave the page open until it says
  **Saved**.
- Edits by two people merge. If both change the same words at the same moment, the other version is
  kept beside the note as "Title (conflict)".
- Deleted notes can be brought back for 60 days, under Settings → **Vaults**.
- Theme, layout and shortcuts belong to each browser; notes and vaults to the server.

## Sync the desktop app

In the web app, Settings → **Sync** shows the **server address** and the **access key**. On your
computer, open Quicknote's Settings → **Sync**, turn it on and enter both. Then choose which vault on
the server each of your vaults syncs with. The rest is in [Sync](sync.md#3-connect-each-device).

The desktop app keeps its notes as files and works offline, as always.

If **Test connection** can't reach the server although a browser can, your system's web view refuses
plain `http://`. Use the same address with `https://`; your computer has to trust your Umbrel's
certificate first.

## Connect an agent

1. In the web app, open Settings → **Agents** and turn on **MCP server**.
2. Copy the command under **Connect**. For Claude Code it looks like this:

   ```bash
   claude mcp add --transport http quicknote http://umbrel.local:7825/mcp \
     --header "Authorization: Bearer <your key>"
   ```

Agents have a key of their own, apart from the sync key. You can share all vaults or only some, make
agents **read-only**, and make a **new key** if one gets out. What agents can do is in
[Agents](mcp.md#tools).

## Move an existing sync server here

Your vaults, their history and the access key move with the server's data folder, so your computers
only need the new address.

1. **Stop the old server** (`docker stop quicknote-sync`, or stop its service), so that everything is
   in its files. Its data folder is the one after `--data`. From Docker, copy it out of the volume:

   ```bash
   docker cp quicknote-sync:/data ./quicknote-data
   ```

2. Install Quicknote on the Umbrel, open it once, then **stop** it (right-click its icon → **Stop**).
3. In the Umbrel's **Files**, open **Apps → krts-quicknote → data** and delete what's inside. The app
   has only just made it; if you've already written notes in it, they'd be gone.
4. Upload these from the old data folder to that place: `index.sqlite3`, the whole `blobs` folder and
   `access-key`.
5. Start the app. Your vaults are there.
6. On each computer, change the **server address** in Settings → Sync. The key and the choice of vaults
   stay as they are.

If you gave the old server its key with `QUICKNOTE_SYNC_KEY`, there's no `access-key` file: make a text
file of that name with the key in it. In a terminal on the Umbrel, the folder is
`~/umbrel/app-data/krts-quicknote/data`, and everything in it must belong to the user `1000:1000`
(`sudo chown -R 1000:1000 <folder>`).

Keep the old data folder until you've seen your notes in the new place, but don't start the old server
again: devices that still sync with it would go their own way.

## Backups

Everything is in the app's data folder, which the Umbrel's own backups include. To copy it by hand, stop
the app first.

## What is open, and to whom

| Address | For | Needs |
| --- | --- | --- |
| `/` and `/web/…` | the web app | your Umbrel login |
| `/v1/…` | sync | the sync key |
| `/mcp` | agents | the agents' key, once you've turned them on |

- Leave **Require Umbrel login** on in the app's settings on the Umbrel. The web app itself asks for no
  key: without the login, whoever reaches the address can read and change everything, and see both
  keys.
- Other apps on the same Umbrel can reach the web app without the login, as with every app that relies
  on it. Install apps you trust.
- Ten wrong keys within ten minutes make an address wait. Behind the Umbrel's login all devices look
  like one address, so after wrong keys other devices with a *wrong* key wait too; those with the right
  key aren't held up.
- `http://` isn't encrypted. Use `https://` on networks you don't trust.

## Without an Umbrel

The web app is part of the sync server's [container image](../server/Dockerfile):

```bash
docker run -d --name quicknote --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v quicknote-sync:/data \
  ghcr.io/l12-krts/quicknote-server:latest --web /usr/share/quicknote/web
```

`--web` also turns on `/mcp`. Put a reverse proxy **with a login** in front of it, and let only `/v1/*`,
`/mcp` and `/mcp/*` through without one. Without `--web` the image is the plain sync server from
[Sync](sync.md#with-docker).
