#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .context
qa_dir="$(mktemp -d "$PWD/.context/desktop-qa.XXXXXX")"
printf '%s\n' "$qa_dir" > .context/last-qa-path
qa_name="NAC QA"
qa_id="dev.nac.qa"
if [[ ${1:-} == --models ]]; then
    touch "$qa_dir/qa-models"
    qa_name="NAC Models QA"
    qa_id="dev.nac.qa.models"
fi
if [[ ${1:-} == --ui ]]; then
    touch "$qa_dir/qa-ui"
fi
mkdir -p "$qa_dir/workspace home"
git init -q -b main "$qa_dir/fixture"
git -C "$qa_dir/fixture" config user.name Fixture
git -C "$qa_dir/fixture" config user.email fixture@localhost
git -C "$qa_dir/fixture" config commit.gpgsign false
git -C "$qa_dir/fixture" config core.hooksPath /dev/null
mkdir -p "$qa_dir/fixture/src"
echo 'export const activeWorkspace = "first";' > "$qa_dir/fixture/src/navigation.ts"
echo 'export const preview = true;' > "$qa_dir/fixture/src/main.js"
printf '%s\n' '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>' > "$qa_dir/fixture/src/preview.svg"
cp tests/serve-workspace-preview.py "$qa_dir/fixture/"
cat > "$qa_dir/fixture/workspace-preview.html" <<'HTML'
<!doctype html><meta charset="utf-8"><title>NAC workspace test</title>
<style>body{margin:48px;background:#173237;color:white;font:24px system-ui}output{display:block;width:max-content;background:#b6efcd;color:#12372e;padding:14px 20px}</style>
<h1>Workspace test</h1><output>Loading</output>
<script>document.querySelector("output").textContent = "Test app is running";</script>
HTML
echo 'WORKSPACE_MCP_QA_MARKER=desktop-env-ok' > "$qa_dir/mcp.env"
git -C "$qa_dir/fixture" add .
git -C "$qa_dir/fixture" -c user.name=Fixture -c user.email=fixture@localhost -c commit.gpgsign=false -c core.hooksPath=/dev/null commit -qm "Initial fixture"
git clone -q --local "$qa_dir/fixture" "$qa_dir/demo-library"
git clone -q --local --bare "$qa_dir/fixture" "$qa_dir/origin.git"
cat > "$qa_dir/demo-library/CONTRIBUTING.md" <<'GUIDE'
## Branch naming
Use `topic/<slug>` for new workspaces and `fix/<description>` for fixes.
Base branch: `integration`
GUIDE
git -C "$qa_dir/demo-library" branch integration
git -C "$qa_dir/demo-library" branch topic/keyboard-navigation
git -C "$qa_dir/fixture" branch feature/sidebar-navigation
git -C "$qa_dir/fixture" branch release/preview
git -C "$qa_dir/fixture" tag release/preview
fixture_tree="$(git -C "$qa_dir/origin.git" rev-parse 'HEAD^{tree}')"
remote_sidebar="$(git -C "$qa_dir/origin.git" -c user.name=Fixture -c user.email=fixture@localhost -c commit.gpgsign=false commit-tree "$fixture_tree" -p HEAD -m "Remote navigation")"
git -C "$qa_dir/origin.git" update-ref refs/heads/feature/sidebar-navigation "$remote_sidebar"
git -C "$qa_dir/origin.git" branch release/stable
git -C "$qa_dir/fixture" fetch -q "$qa_dir/origin.git" 'refs/heads/*:refs/remotes/origin/*'
git -C "$qa_dir/fixture" symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/main
oid="$(git -C "$qa_dir/fixture" rev-parse HEAD)"
for ((i=1;i<=85;i++)); do printf 'create refs/heads/topic/qa-%03d %s\n' "$i" "$oid"; done | git -C "$qa_dir/fixture" update-ref --stdin
project="$qa_dir/picker-home/Projects/remote folder's project"
mkdir -p "$project/src"
cat > "$project/src/workspace.ts" <<'SOURCE'
export interface Workspace {
  name: string;
  directory: string;
}

export function resolveWorkspace(
  workspaces: Workspace[],
  active: string,
): Workspace | undefined {
  return workspaces.find((workspace) => {
    return workspace.name === active;
  });
}
SOURCE
mkdir -p "$project/tests" "$qa_dir/picker-home/.hidden-projects"
echo '# Remote workspace' > "$project/README.md"
echo 'export const transport = "ssh";' > "$project/src/connection.ts"
cp tests/fixture-agent.sh "$qa_dir/fixture-agent"
cp tests/fixture-model-api.py tests/fixture-workspace-tools.py tools/workspace-mcp/tests/stdio_client.py "$qa_dir/"
chmod 700 "$qa_dir/fixture-agent"
mkdir -p "$qa_dir/fixture-bin"
cp tests/fixture-gh.sh "$qa_dir/fixture-gh"
chmod 700 "$qa_dir/fixture-gh"
printf '#!/bin/sh\nexit 99\n' > "$qa_dir/fixture-bin/brew"
chmod 700 "$qa_dir/fixture-bin/brew"
git -C "$qa_dir/fixture" remote add origin https://github.com/other-owner/fixture.git
# A separate bundle name and ID isolate both SQLite and the WKWebView data store.
npx --no-install tauri build --bundles app --features desktop-qa --config "{\"identifier\":\"$qa_id\",\"productName\":\"$qa_name\",\"plugins\":{\"updater\":{\"endpoints\":[]}}}"
qa_app="$PWD/src-tauri/target/release/bundle/macos/$qa_name.app"
qa_pid=""
finish(){
    if [[ -n "$qa_pid" ]]; then
        local app_pid
        app_pid="$(/usr/sbin/lsof -t "$qa_dir/app.lock" 2>/dev/null || true)"
        if [[ -n "$app_pid" ]]; then kill "$app_pid" 2>/dev/null || true; fi
        kill "$qa_pid" 2>/dev/null || true
    fi
}
python3 tests/loopback-ssh.py "$qa_dir" >"$qa_dir/ssh.log" 2>&1 &
sshd_pid=$!
cleanup(){ finish; kill "$sshd_pid" 2>/dev/null || true; rm -f "$qa_dir/client-key" "$qa_dir/host-key"; }
quit_app(){
    touch "$qa_dir/qa-quit"
    wait "$qa_pid"
    qa_pid=""
    rm -f "$qa_dir/qa-quit"
}
trap cleanup EXIT
launch(){
    # WKWebView needs a foreground window for animation frames and keyboard focus.
    open -n -W --env NAC_DATA_DIR="$qa_dir" --env CODEX_HOME="$qa_dir/codex-home" --env CODEX_SQLITE_HOME="$qa_dir/codex-home" --stdout "$qa_dir/stdout.log" --stderr "$qa_dir/stderr.log" "$qa_app" &
    qa_pid=$!
    local step="" last="" idle=0
    for ((i=0;i<2400;i++)); do
        [[ -e "$qa_dir/result.json" ]] && break
        if [[ -f "$qa_dir/current-step" ]]; then step="$(<"$qa_dir/current-step")"; fi
        if [[ "$step" != "$last" ]]; then idle=0; last="$step"; else idle=$((idle+1)); fi
        if [[ $idle == 60 ]]; then open "$qa_app"; fi
        [[ $idle -lt 900 ]] || break
        sleep .1
    done
    if [[ ! -f "$qa_dir/result.json" ]]; then
        echo "Desktop QA timed out. Last step: $(cat "$qa_dir/current-step" 2>/dev/null || echo startup)" >&2
        return 1
    fi
    cat "$qa_dir/result.json"
    python3 -c 'import json,sys;sys.exit(not json.load(open(sys.argv[1]))["ok"])' "$qa_dir/result.json"
}
launch
if [[ -f "$qa_dir/qa-ui" ]]; then
    quit_app
    for shot in workspace-paste inline-composer model-drag ui-light ui-narrow attachment-preview home-welcome home-overview workspace-search workspace-search-light; do cp "$qa_dir/$shot.png" ".context/$shot.png"; done
    mv "$qa_dir/result.json" "$qa_dir/first-pass"
    launch
    quit_app
    exit 0
fi
if [[ -f "$qa_dir/qa-models" ]]; then
    quit_app
    mv "$qa_dir/result.json" "$qa_dir/first-pass"
    launch
    quit_app
    for shot in model-presets model-picker choice-slate choice-light choice-dark; do cp "$qa_dir/$shot.png" ".context/$shot.png"; done
    exit 0
fi
for shot in local-workspace remote-project settings-general first-run composer agent-activity workspace-tools-chat workspace-tools-preview project-hosts project-folders workspace-create branch-picker repo-picker sidebar-project-menu sidebar-workspace-menu sidebar-workspace-heading model-picker ultra-composer workspace-close settings-appearance settings-shortcuts settings-agents settings-usage empty-chat; do
    for ((i=0;i<60;i++)); do [[ -s "$qa_dir/$shot.png" ]] && break; sleep .1; done
    test -s "$qa_dir/$shot.png"
    cp "$qa_dir/$shot.png" ".context/$shot.png"
done
quit_app
mv "$qa_dir/result.json" "$qa_dir/first-pass"
launch
quit_app
mv "$qa_dir/result.json" "$qa_dir/second-pass"
launch
quit_app
