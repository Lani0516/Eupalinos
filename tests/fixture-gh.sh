#!/bin/sh
# This executable only serves the temporary QA profile.
set -eu
dir=${CONDUCTOR_PRO_DATA_DIR:?}
case "$*" in
  *"auth status"*) test -e "$dir/gh-connected";;
  *"users/other-owner"*) printf '%s\n' '{"login":"other-owner","name":"Other Owner","avatar_url":"https://avatars.githubusercontent.com/u/202"}';;
  *"api "*" user "*) test -e "$dir/gh-connected" && printf '%s\n' '{"login":"fixture-user","name":"Jordan","avatar_url":"https://avatars.githubusercontent.com/u/101"}';;
  *"issue list"*) printf '%s\n' '[{"number":12,"title":"Align workspace shortcuts","updatedAt":"2026-11-26"}]';;
  *"pr list"*) printf '%s\n' '[{"number":23,"title":"Improve keyboard navigation","updatedAt":"2026-11-26"}]';;
  *) exit 1;;
esac
