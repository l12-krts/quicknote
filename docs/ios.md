# Quicknote on iPhone

A native app for iPhones with iOS 26 or later. It keeps the same plain `.md` files as the desktop
app, and syncs with the same server.

## Install it

The app isn't in the App Store. You sign it with your own Apple account and put it on your phone
("sideloading"). A free Apple account will do.

1. Download `Quicknote_…_ios-unsigned.ipa` from the
   [releases page](https://github.com/l12-krts/quicknote/releases). Builds of a pull request are
   under its **iOS** check, in the `quicknote-ios` artifact.
2. Install [SideStore](https://sidestore.io) or [AltStore](https://altstore.io) on your phone, the
   way their guides describe.
3. Open the `.ipa` with it.

With a free account the signature lasts seven days. SideStore and AltStore renew it for you; if it
does run out, the app doesn't open until it's renewed, and your notes stay where they are. Deleting
the app deletes its notes from the phone, so sync or copy them first.

## Sync

**Settings → Sync**: enter the address and the access key of your server, the same as on the
desktop. Then put the open vault on the server, join it with one that's there, or download one.
There is no server yet? [Set one up](sync.md).

The app syncs while it's open. In the background iOS decides when an app may work, so changes from
other devices can wait until you open Quicknote again.

If two devices changed the same lines, the note keeps the phone's version until you choose, under
**Settings → Sync** or the row at the top of the list.

## Make it yours

The button at the top right of the list opens **Settings**. At half height, you see changes behind it.

| Page | What you can change |
| --- | --- |
| Colors | Themes, accent color, tinted glass, [theme files](custom-themes.md) from the desktop, your own theme |
| Fonts and text | Fonts of the notes and of the interface, text size, line spacing |
| Shape and motion | Corners, spacing, lines, shadows, less motion, haptics |
| Buttons and toolbars | Which buttons are in each bar, in the ⋯ menu and over the keyboard, and their order |
| Notes list | List, compact or gallery, what rows show, grouping, sorting, swipes |
| Home screen | Which sections there are and their order: folders, pinned, today's tasks, calendar, quick capture, tags and more |
| Editor | Whether Markdown marks show near the caret, never or always; the block menu's key; spelling |

## Your files

Each vault is a folder, which you also find in the **Files** app under On My iPhone → Quicknote.
Deleted notes go in the vault's hidden trash, as on the desktop. On the phone they're removed from
it after 30 days.

The access key is kept in the phone's keychain. Some ways of signing leave an app without one; then
it's kept in a file only the app can read.

## Build it

The app is in [`ios/`](../ios): `QuicknoteKit` is the core (it also builds and tests on Linux with
`swift test`), `App` the app. You need a Mac with Xcode 26 and
[XcodeGen](https://github.com/yonaskolb/XcodeGen):

```bash
ios/scripts/xcodegen.sh          # makes ios/App/Quicknote.xcodeproj
open ios/App/Quicknote.xcodeproj
```

Run it with the argument `-demo` to start with sample notes in a temporary vault.
