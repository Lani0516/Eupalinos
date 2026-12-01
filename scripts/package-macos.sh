#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(node -p "require('./src-tauri/tauri.conf.json').version")
if [[ ${1:-} == --release ]]; then version=${NAC_RELEASE_VERSION:-$version}; fi
if [[ ! $version =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
    echo 'Expected a major.minor.patch release version.' >&2
    exit 1
fi
product=$(node -p "require('./src-tauri/tauri.conf.json').productName")
app="$product.app"
target_root=$(cargo metadata --no-deps --format-version 1 --manifest-path src-tauri/Cargo.toml | node -p "JSON.parse(require('fs').readFileSync(0)).target_directory")
arch=$(uname -m)
args=(--ci --bundles app,dmg)
if [[ ${1:-} == --release ]]; then
    arch=universal
    target_root="$target_root/universal-apple-darwin"
    export TAURI_SIGNING_PRIVATE_KEY="${TAURI_SIGNING_PRIVATE_KEY:-$HOME/.tauri/nac.key}"
    expected=$(node -p "require('./src-tauri/tauri.conf.json').plugins.updater.pubkey")
    if [[ ! -s "$TAURI_SIGNING_PRIVATE_KEY" || ! -s "$TAURI_SIGNING_PRIVATE_KEY.pub" ]] ||
        [[ $(cat "$TAURI_SIGNING_PRIVATE_KEY.pub") != "$expected" ]]; then
        echo 'Supply the NAC release signing key file and its matching .pub file.' >&2
        exit 1
    fi
    args+=(--target universal-apple-darwin --config "{\"version\":\"$version\",\"bundle\":{\"createUpdaterArtifacts\":true}}")
fi
node_modules/.bin/tauri build "${args[@]}"
bundles="$target_root/release/bundle"
bundle="$bundles/macos/$app"
codesign --verify --strict --deep "$bundle"
mkdir -p release
if [[ $arch == universal ]]; then
    bash scripts/check-macos-architectures.sh "$bundle/Contents/MacOS/nac"
    out="release/v$version"
    mkdir -p "$out"
    # Keep the published asset names compatible with the existing update feed.
    cp "$bundles/dmg/${product}_${version}_universal.dmg" "$out/NAC-macOS-universal.dmg"
    cp "$bundles/macos/$app.tar.gz" "$out/NAC.app.tar.gz"
    cp "$bundles/macos/$app.tar.gz.sig" "$out/NAC.app.tar.gz.sig"
    node scripts/release-manifest.mjs "$out" "$version"
    NAC_VERIFY_RELEASE="$PWD/$out" cargo test --quiet --manifest-path src-tauri/Cargo.toml \
        updates::release_tests::signed_release_matches_the_pinned_key_and_announced_version -- --ignored
    echo "Public release assets: $out"
else
    ditto "$bundle" "release/$app"
    ditto -c -k --sequesterRsrc --keepParent "$bundle" "release/$product-macOS-$arch.zip"
    dmg_arch=$arch
    [[ $arch != arm64 ]] || dmg_arch=aarch64
    [[ $arch != x86_64 ]] || dmg_arch=x64
    cp "$bundles/dmg/${product}_${version}_${dmg_arch}.dmg" "release/$product-macOS-$arch.dmg"
fi
