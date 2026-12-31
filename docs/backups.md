# Backups

The desktop app can keep compressed copies of your notes in a folder you choose. Backups are **off until
you choose one**: Settings (`Ctrl+,`) → **Backups** → **Choose folder…**

An external drive, or a folder another program syncs, also protects your notes if this computer fails.
The folder can't be inside a vault.

- **Automatic backups** are made once a day while Quicknote is open, for every vault, and only if a note
  has changed. They are kept for 30 days; the newest one always stays. The switch turns them off.
- **Back up now** makes one whenever you like. These stay until you delete them.

If a daily backup fails (the drive isn't connected, a note can't be read), Quicknote says so and tries
again.

## Restoring

Pick a backup under **Restore**. It lists the notes that are different now or no longer in the vault;
the eye shows a note's text. **Restore** puts that text back. What the note said until then is backed up
first, and the notice has an **Undo**. **Restore all…** does this for every note listed; notes made since
the backup stay as they are.

## What's in them

One `.zip` per backup, in a folder named after the vault, which any archive tool opens:

```
Backups/Notes/2026-12-31 14-05-12 (daily).zip
```

They hold the Markdown notes in their folders, without attachments. Nothing in them is encrypted.

The browser version has no backups of its own: its server keeps replaced versions for 60 days (see
[sync](sync.md)).
