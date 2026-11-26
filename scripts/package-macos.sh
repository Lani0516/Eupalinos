#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
app="NAC.app"
bundle="src-tauri/target/release/bundle/macos/$app"
codesign --verify --strict --deep "$bundle"
mkdir -p release
ditto "$bundle" "release/$app"
ditto -c -k --sequesterRsrc --keepParent "release/$app" "release/NAC-macOS-$(uname -m).zip"
du -sk "release/$app"
