#!/bin/bash
set -euo pipefail

slices=$(lipo -archs "$1")
for required in arm64 x86_64; do
    if [[ " $slices " != *" $required "* ]]; then
        echo "Missing $required in $1 (found: $slices)" >&2
        exit 1
    fi
done
