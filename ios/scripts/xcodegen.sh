#!/bin/bash
# Makes ios/App/Quicknote.xcodeproj out of project.yml, with an XcodeGen that's
# installed or else a downloaded one.
set -euo pipefail
cd "$(dirname "$0")/../App"
if ! command -v xcodegen >/dev/null; then
  version=${XCODEGEN_VERSION:?Install XcodeGen (brew install xcodegen), or set XCODEGEN_VERSION to download it}
  folder=$(mktemp -d)
  curl -fsSL -o "$folder/xcodegen.zip" "https://github.com/yonaskolb/XcodeGen/releases/download/$version/xcodegen.zip"
  unzip -q "$folder/xcodegen.zip" -d "$folder"
  PATH="$folder/xcodegen/bin:$PATH"
fi
xcodegen generate
