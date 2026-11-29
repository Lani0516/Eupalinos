#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
printf 'int main(void) { return 0; }\n' > "$fixture/main.c"
xcrun clang -arch arm64 -arch x86_64 "$fixture/main.c" -o "$fixture/universal"
bash scripts/check-macos-architectures.sh "$fixture/universal"
for cpu in arm64 x86_64; do
    xcrun clang -arch "$cpu" "$fixture/main.c" -o "$fixture/$cpu"
    if bash scripts/check-macos-architectures.sh "$fixture/$cpu" 2>"$fixture/error"; then
        echo "Single-architecture executable was accepted: $cpu" >&2
        exit 1
    fi
    expected=arm64
    [[ $cpu != arm64 ]] || expected=x86_64
    grep -F "Missing $expected " "$fixture/error"
done
echo 'Universal accepted; both single-architecture executables rejected.'
