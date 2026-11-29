#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .context
qa_dir="$(mktemp -d "$PWD/.context/desktop-qa.XXXXXX")"
printf '%s\n' "$qa_dir" > .context/last-qa-path
git init -q -b main "$qa_dir/fixture"
mkdir -p "$qa_dir/fixture/src"
echo 'export const activeWorkspace = "first";' > "$qa_dir/fixture/src/navigation.ts"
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
cp tests/fixture-workspace-tools.py tools/workspace-mcp/tests/stdio_client.py "$qa_dir/"
chmod 700 "$qa_dir/fixture-agent"
mkdir -p "$qa_dir/fixture-bin"
cp tests/fixture-gh.sh "$qa_dir/fixture-gh"
chmod 700 "$qa_dir/fixture-gh"
printf '#!/bin/sh\nexit 99\n' > "$qa_dir/fixture-bin/brew"
chmod 700 "$qa_dir/fixture-bin/brew"
git -C "$qa_dir/fixture" remote add origin https://github.com/other-owner/fixture.git
# A separate bundle name and ID isolate both SQLite and the WKWebView data store.
npx --no-install tauri build --bundles app --features desktop-qa --config '{"identifier":"dev.nac.qa","productName":"NAC QA","plugins":{"updater":{"endpoints":[]}}}'
qa_app="$PWD/src-tauri/target/release/bundle/macos/NAC QA.app"
qa_binary=$(/usr/libexec/PlistBuddy -c "Print :CFBundleExecutable" "$qa_app/Contents/Info.plist")
qa_exec="$qa_app/Contents/MacOS/$qa_binary"
qa_pid=""
finish(){ if [[ -n "$qa_pid" ]]; then kill "$qa_pid" 2>/dev/null || true; fi; }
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
    NAC_DATA_DIR="$qa_dir" "$qa_exec" >"$qa_dir/stderr.log" 2>&1 &
    qa_pid=$!
    for ((i=0;i<400;i++)); do
        [[ -e "$qa_dir/result.json" ]] && break
        sleep .1
    done
    cat "$qa_dir/result.json"
    python3 -c 'import json,sys;sys.exit(not json.load(open(sys.argv[1]))["ok"])' "$qa_dir/result.json"
}
launch
for shot in local-workspace remote-project settings-general first-run composer workspace-tools-chat workspace-tools-preview project-hosts project-folders; do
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
