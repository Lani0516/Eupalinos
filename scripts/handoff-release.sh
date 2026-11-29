#!/bin/bash
set -euo pipefail
host=$1
assets=$2
tag="v$NAC_RELEASE_VERSION"
ref="refs/heads/handoff/$tag"
files=(NAC-macOS-universal.dmg NAC.app.tar.gz NAC.app.tar.gz.sig latest.json)

# Only the separate, public checkout is ever pushed. The application checkout
# and its git objects must never be used as the source of the public branch.
if [[ $(git -C "$host" remote get-url origin) != git@github.com:Lani0516/nac-releases.git ]]; then
    echo 'Unexpected release host remote.' >&2
    exit 1
fi
git -C "$host" config user.name 'NAC release'
git -C "$host" config user.email 'nac-release@users.noreply.github.com'
existing=$(git -C "$host" ls-remote --heads origin "$ref")
if [[ -n "$existing" ]]; then
    git -C "$host" fetch --depth=1 origin "$ref"
    git -C "$host" switch --detach FETCH_HEAD
    jq -e --arg id "$NAC_RELEASE_BUILD" --arg v "$NAC_RELEASE_VERSION" '.build == $id and .version == $v' "$host/assets/latest.json" >/dev/null
    git -C "$host" commit --allow-empty -m "Retry publication of NAC $tag"
else
    mkdir "$host/assets"
    for file in "${files[@]}"; do
        install -m 0644 "$assets/$file" "$host/assets/$file"
        git -C "$host" add -- "assets/$file"
    done
    git -C "$host" commit -m "Stage signed NAC $tag"
fi
git -C "$host" push origin "HEAD:$ref"
