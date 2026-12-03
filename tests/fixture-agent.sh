#!/bin/sh
# A deterministic Codex JSONL peer for desktop tests; no model or account needed.
set -eu
if [ "${1:-}" = "app-server" ]; then exec python3 "$(dirname "$0")/fixture-model-api.py" codex; fi
if [ "${1:-}" = "-p" ] && [ "${2:-}" = "--input-format" ]; then exec python3 "$(dirname "$0")/fixture-model-api.py" claude; fi
prompt=$(cat)
case "$prompt" in
  "Workspace review 1
Workspace review 2"*)
    # Cross the 80-message history boundary inside one disposable turn.
    python3 - <<'PYTHON'
import json
for i in range(82):
    print(json.dumps({"type":"item.completed","item":{"type":"command_execution","id":f"review-{i}","command":"git status --short","exit_code":0}}))
print(json.dumps({"type":"item.completed","item":{"type":"agent_message","text":"Workspace review complete."}}))
print(json.dumps({"type":"turn.completed"}))
PYTHON
    exit 0 ;;
  "Verify inline attachments"*)
    echo '{"type":"thread.started","thread_id":"11111111-1111-4111-8111-111111111111"}'
    printf '%s' "$prompt" > "$NAC_DATA_DIR/attachment-prompt"
    python3 - "$@" <<'PY'
import json, os, re, sqlite3, sys
from pathlib import Path
prompt = open(os.environ['NAC_DATA_DIR'] + '/attachment-prompt').read()
paths = re.findall(r'@(\.context/attachments/[0-9a-f-]{36}/attachment\.(?:png|jpg|gif|webp|txt))', prompt)
images = [sys.argv[i+1] for i, arg in enumerate(sys.argv[:-1]) if arg == '--image']
receipt = {'files': [os.path.isfile(p) for p in paths], 'images': len(images), 'image_files': all(os.path.isfile(p) for p in images), 'prompt': prompt}
print(json.dumps({'type':'item.completed','item':{'type':'agent_message','text':json.dumps(receipt)}}))
# Real Codex exec writes token_count to its rollout, not the JSON stdout stream.
home = Path(os.environ['NAC_DATA_DIR']) / 'codex-home'
session = '11111111-1111-4111-8111-111111111111'
day = home / 'sessions/2026/12/03'
day.mkdir(parents=True, exist_ok=True)
rollout = day / f'rollout-2026-12-03T12-00-00-{session}.jsonl'
packet = {'type':'event_msg','payload':{'type':'token_count','info':{'last_token_usage':{'total_tokens':291100},'model_context_window':828400},'rate_limits':{'primary':{'used_percent':10,'window_minutes':300}}}}
rollout.write_text(json.dumps(packet) + '\n')
with sqlite3.connect(home / 'state_5.sqlite') as index:
    index.execute('CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY, cwd TEXT, rollout_path TEXT)')
    index.execute('INSERT OR REPLACE INTO threads VALUES(?,?,?)', (session, os.getcwd(), str(rollout)))
PY
    echo '{"type":"turn.completed","usage":{"input_tokens":4800,"output_tokens":320}}'
    exit 0 ;;
esac
session=""
previous=""
for token do
    if [ "$token" = "-" ]; then session=$previous; fi
    previous=$token
done
case "$prompt" in
  "Check model options"|"Check resumed model options"|"Check a newly advertised effort")
    echo '{"type":"thread.started","thread_id":"44444444-4444-4444-8444-444444444444"}'
    # Echo exact argv to the isolated transcript so QA can check what reached the process.
    python3 -c 'import json,sys; print(json.dumps({"type":"item.completed","item":{"type":"agent_message","text":json.dumps(sys.argv[1:])}}))' "$@"
    exit 0 ;;
  "Eupalinos workspace naming"*)
    test ! -d .git
    case "$prompt" in *'"branch_prefixes":["topic/","fix/"]'*) ;; *) exit 3;; esac
    case "$prompt" in
      *'Brief fixture turn'*)
        case "$*" in *'service_tier="default"'*'model_reasoning_effort="low"'*'--ephemeral'*'--model gpt-6-luna'*) ;; *) exit 5;; esac;;
    esac
    echo '{"type":"thread.started","thread_id":"33333333-3333-4333-8333-333333333333"}'
    sleep 1
    echo '{"type":"item.completed","item":{"type":"agent_message","text":"{\"title\":\"工作區鍵盤導覽\",\"branch\":\"topic/keyboard-navigation\"}"}}'
    exit 0
    ;;
  "Capture the workspace test page"|"Hold the workspace test program"|"Check the occupied Run action"|"Inspect workspace tools in Plan")
    exec python3 "$NAC_DATA_DIR/fixture-workspace-tools.py" "$prompt" "$@"
    ;;
esac
if [ "$prompt" = "Brief fixture turn" ]; then
    if [ "$(git branch --show-current)" = "topic/keyboard-navigation-2" ]; then
        case "$*" in *'model_reasoning_effort="max"'*'service_tier="fast"'*"exec --json --model fixture-standard -"*) ;; *) exit 4;; esac
    fi
    sleep 1
    echo '{"type":"thread.started","thread_id":"55555555-5555-4555-8555-555555555555"}'
    echo '{"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"total_tokens":700},"model_context_window":2000},"rate_limits":{"primary":{"used_percent":12}}}}'
    printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"Brief turn finished."}}'
    exit 0
fi
if [ "$prompt" = "Queued follow-up" ] || [ "$prompt" = "Interrupt follow-up" ]; then
    printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"Follow-up received."}}'
    exit 0
fi
if [ "$prompt" = "Hold this fixture turn" ]; then
    echo '{"type":"thread.started","thread_id":"22222222-2222-4222-8222-222222222222"}'
    sleep 25
    exit 0
fi
case "$*" in
  *"resume --json "*)
    [ "$session" = "11111111-1111-4111-8111-111111111111" ] || exit 2
    echo '{"type":"item.completed","item":{"type":"agent_message","phase":"commentary","text":"I found where the workspace selection resets. I’ll update the navigation file and check the diff."}}'
    echo '{"type":"item.started","item":{"type":"file_change","id":"edit","changes":[{"kind":"update","path":"src/navigation.ts"}]}}'
    printf '%s\n' 'export const activeWorkspace = "navigation";' > src/navigation.ts
    if [ "$prompt" = "Apply the change and summarize it." ]; then printf 'Local working note\n' > scratch-local.txt; fi
    echo '{"type":"item.completed","item":{"type":"file_change","id":"edit","changes":[{"kind":"update","path":"src/navigation.ts"}]}}'
    echo '{"type":"item.started","item":{"type":"command_execution","id":"diff","command":"/bin/bash -lc \"git diff -- src/navigation.ts\"","status":"in_progress"}}'
    git diff -- src/navigation.ts >/dev/null
    if [ "$prompt" = "Apply the change and summarize it." ]; then
      waits=0
      until [ -f "$NAC_DATA_DIR/release-activity" ]; do
        if [ "$waits" -ge 600 ]; then
          printf '%s\n' "Timed out waiting for the desktop activity check" >&2
          exit 6
        fi
        sleep .1
        waits=$((waits + 1))
      done
    else
      sleep 2.5
    fi
    echo '{"type":"item.completed","item":{"type":"command_execution","id":"diff","command":"/bin/bash -lc \"git diff -- src/navigation.ts\"","exit_code":0}}'
    printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"Updated `src/navigation.ts` to retain the selected workspace.\n\n- The sidebar now reopens the active workspace.\n- The change is available in the Changes panel."}}'
    ;;
  *"resume"*) echo "Invalid conversation resume arguments" >&2; exit 2;;
  *)
    printf '%s\n' '{"type":"thread.started","thread_id":"11111111-1111-4111-8111-111111111111"}'
    printf '%s\n' '{"type":"item.completed","item":{"type":"command_execution","command":"git status --short"}}'
    printf '%s\n' '{"type":"item.completed","item":{"type":"agent_message","text":"Reviewed the **workspace navigation**. The sidebar currently opens the first workspace after a restart.\n\nI can preserve the selected workspace and keep the review panel in sync."}}'
    ;;
esac

printf '%s\n' '{"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"total_tokens":1420},"model_context_window":32768},"rate_limits":{"primary":{"used_percent":12,"window_minutes":300}}}}'
printf '%s\n' '{"type":"turn.completed","usage":{"input_tokens":1200,"output_tokens":80}}'
