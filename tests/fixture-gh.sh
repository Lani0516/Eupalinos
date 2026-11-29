#!/bin/sh
# This executable only serves the temporary QA profile.
set -eu
dir=${NAC_DATA_DIR:?}
case "$*" in
  *"user/repos?"*) printf '%s\n' '[{"name":"fixture-owner/imported","private":true}]';;
  "repo clone "*) git -c core.hooksPath=/dev/null clone -q --no-local -- "$dir/fixture" "$4" && git -C "$4" remote set-url origin "https://github.com/$3.git";;
  *"auth status"*) test -e "$dir/gh-connected";;
  *"users/other-owner"*) printf '%s\n' '{"login":"other-owner","name":"Other Owner","avatar_url":"https://avatars.githubusercontent.com/u/202"}';;
  *"api "*" user "*) test -e "$dir/gh-connected" && printf '%s\n' '{"login":"fixture-user","name":"Jordan","avatar_url":"https://avatars.githubusercontent.com/u/101"}';;
  *"issue list"*) printf '%s\n' '[{"number":12,"title":"Align workspace shortcuts","updatedAt":"2026-11-26"}]';;
  *"repo view "*"defaultBranchRef"*) printf '%s\n' '{"defaultBranchRef":{"name":"main"}}';;
  *"pr list "*"number,isCrossRepository"*) if test -f "$dir/pr-created";then printf '%s\n' '[{"number":42,"isCrossRepository":false}]';else printf '[]\n';fi;;
  *"pr create"*) test -e "$dir/gh-connected"; printf '%s\n' "$@" > "$dir/pr-created"; printf 'https://github.com/other-owner/fixture/pull/42\n';;
  *"pr list"*) printf '%s\n' '[{"number":23,"title":"Improve keyboard navigation","updatedAt":"2026-11-26"}]';;
  *) exit 1;;
esac
