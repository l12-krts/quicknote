# Quicknote on Android

A native app for phones with Android 8 or later. It keeps the same plain `.md` files as the desktop
app, and syncs with the same server. It looks and works like [the iPhone app](ios.md).

## Install it

The app isn't in the Play Store. You download it and open the file.

1. On your phone, download `Quicknote_…_android.apk` from the
   [releases page](https://github.com/l12-krts/quicknote/releases). Builds of a pull request are
   under its **Android** check, in the `quicknote-android` artifact.
2. Open it. The first time, Android asks to let your browser or Files app install apps.
3. Play Protect may say it doesn't know the app. Choose **More details → Install anyway**.

To update, install the newer file over the app; your notes stay. That only works between files
signed with the same key: a file named `…-test-key.apk` has a key of its own. Deleting the app
deletes its notes from the phone, so sync or copy them first.

## Sync

**Settings → Sync**: enter the address and the access key of your server, the same as on the
desktop. Then put the open vault on the server, join it with one that's there, or download one.
There is no server yet? [Set one up](sync.md).

The app syncs while it's open, once more when you leave it, and about every half hour in the
background. Android may put the background syncs off to save power.

If two devices changed the same lines, the note keeps the phone's version until you choose, under
**Settings → Sync** or the row at the top of the list.

## Make it yours

The button at the top right of the list opens **Settings and Customize**. At half height, you see
changes behind it.

| Page | What you can change |
| --- | --- |
| Colors | Themes, accent color, tinted glass, [theme files](custom-themes.md) from the desktop, your own theme |
| Fonts and text | Fonts of the notes and of the interface (Allo, as on the desktop, unless you choose another), the shape of the letter a, text size, line spacing |
| Shape and motion | Corners, spacing, lines, shadows, less motion, haptics |
| Buttons and toolbars | Which buttons are in each bar, in the ⋯ menu and over the keyboard, and their order |
| Notes list | List, compact or gallery, what rows show, grouping, sorting, swipes |
| Home screen | Which sections there are and their order: folders, pinned, today's tasks, calendar, quick capture, tags and more |
| Editor | Whether Markdown marks show near the caret, never or always; the block menu's key; spelling |

The glass of the bars and menus blurs what's behind it from Android 12 on, and bends it at the edges
from Android 13 on. Older versions show a plain surface instead.

## Your files

Each vault is a folder. Other apps reach it through Android's **Files** app: Quicknote is in its side
menu. Deleted notes go in the vault's hidden trash, as on the desktop. On the phone they're removed
from it after 30 days.

The access key is encrypted with a key from the phone's keystore. If a phone's keystore doesn't
work, it's kept in a file only the app can read. Android's own backup copies your notes and
settings, not the access key.

## Build it

The app is in [`android/`](../android): `core` is everything without a screen (plain Kotlin), `app`
the app, and `probe` runs the core as a device in the [sync tests](../tests/sync). You need JDK 21 and
the Android SDK:

```bash
cd android
./gradlew :app:installDebug                 # on a connected phone or emulator
./gradlew :core:test :app:testDebugUnitTest # no phone needed; pictures land in app/build/pictures
```

With `QN_SYNC_SERVER_BIN` set to a built sync server, the tests also sync with it, and
`node android/scripts/sync-scenarios.mjs` (after `./gradlew :probe:installDist`) runs the desktop app's
sync scenarios with Android devices.

Start a debug build with sample notes in a temporary vault:

```bash
adb shell am start -n com.l12.quicknote/.MainActivity --ez demo true
```

### Signing

`./gradlew :app:assembleRelease` signs with the key in `QUICKNOTE_KEYSTORE` (a file, with the alias
`quicknote`) and `QUICKNOTE_KEYSTORE_PASSWORD`, or with your debug key without them. Make one, and keep
it safe: without it nobody can publish an update for the installed app.

```bash
keytool -genkeypair -keystore release.keystore -storetype PKCS12 -alias quicknote \
  -keyalg RSA -keysize 4096 -validity 20000 -dname "CN=Quicknote"
```

For builds on GitHub, add two repository secrets: `ANDROID_KEYSTORE` (`base64 -w0 release.keystore`)
and `ANDROID_KEYSTORE_PASSWORD`.
