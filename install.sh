#!/usr/bin/env bash
# Installs the QuickNote AppImage for the current user: ~/.local/bin/quicknote
# plus a desktop entry. Pass a downloaded AppImage, or nothing to fetch the
# latest release from GitHub.
#
#   ./install.sh                                  # latest release
#   ./install.sh ~/Downloads/QuickNote_*.AppImage # a file you downloaded
set -euo pipefail

REPO="l12-krts/quicknote"
SOURCE_PATH="${1:-}"
ICON_PATH="${2:-$(dirname "$0")/build/qn.png}"

BIN_DIR="$HOME/.local/bin"
TARGET_BIN="$BIN_DIR/quicknote"
ICON_DIR="$HOME/.local/share/icons/hicolor/256x256/apps"
DESKTOP_DIR="$HOME/.local/share/applications"
DESKTOP_FILE="$DESKTOP_DIR/quicknote.desktop"

mkdir -p "$BIN_DIR" "$DESKTOP_DIR" "$ICON_DIR"

if [[ -z "$SOURCE_PATH" ]]; then
  echo "Looking up the latest QuickNote release..."
  url=$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" \
    | grep -o '"browser_download_url": *"[^"]*\.AppImage"' \
    | head -n 1 | sed 's/.*"\(https[^"]*\)"/\1/')
  if [[ -z "$url" ]]; then
    echo "No AppImage found in the latest release of $REPO." >&2
    exit 1
  fi
  SOURCE_PATH="$(mktemp -d)/QuickNote.AppImage"
  echo "Downloading $url"
  curl -fL --progress-bar -o "$SOURCE_PATH" "$url"
fi

if [[ ! -f "$SOURCE_PATH" ]]; then
  echo "File not found: $SOURCE_PATH" >&2
  echo "Usage: ./install.sh [QuickNote.AppImage] [icon.png]" >&2
  exit 1
fi

install -m 755 "$SOURCE_PATH" "$TARGET_BIN"
echo "Installed: $TARGET_BIN"

if [[ -f "$ICON_PATH" ]]; then
  install -m 644 "$ICON_PATH" "$ICON_DIR/quicknote.png"
fi

if [[ ":$PATH:" != *":$BIN_DIR:"* ]]; then
  for profile in "$HOME/.bashrc" "$HOME/.zshrc"; do
    if [[ -f "$profile" ]] && ! grep -Fq 'PATH="$HOME/.local/bin:$PATH"' "$profile"; then
      printf '\nexport PATH="$HOME/.local/bin:$PATH"\n' >> "$profile"
      echo "Added ~/.local/bin to PATH in $profile"
    fi
  done
fi

cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=QuickNote
Comment=Notes for programmers
Exec=$TARGET_BIN %U
Icon=quicknote
Terminal=false
Categories=Utility;TextEditor;Office;
StartupWMClass=quicknote
StartupNotify=true
EOF
echo "Created desktop entry: $DESKTOP_FILE"

command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DESKTOP_DIR" >/dev/null 2>&1 || true

echo "Done. Launch QuickNote from your app menu, or run: quicknote"
