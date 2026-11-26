#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
app="src-tauri/target/release/bundle/macos/Conductor Pro.app"
codesign --verify --strict --deep "$app"
mkdir -p release
ditto "$app" "release/Conductor Pro.app"
ditto -c -k --sequesterRsrc --keepParent "release/Conductor Pro.app" "release/Conductor-Pro-macOS-$(uname -m).zip"
du -sk "release/Conductor Pro.app"
