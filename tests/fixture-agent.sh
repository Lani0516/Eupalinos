#!/bin/sh
# A deterministic Codex JSONL peer for desktop tests; no model or account needed.
set -eu
prompt=$(cat)
case "$prompt" in
  "Capture the workspace test page"|"Hold the workspace test program"|"Check the occupied Run action"|"Inspect workspace tools in Plan")
    exec python3 "$CONDUCTOR_PRO_DATA_DIR/fixture-workspace-tools.py" "$prompt" "$@"
    ;;
esac
if [ "$prompt" = "Brief fixture turn" ]; then
    sleep 1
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
  *"resume --json 11111111-1111-4111-8111-111111111111 -"*)
    printf '%s\n' 'export const activeWorkspace = "navigation";' > src/navigation.ts
    printf '%s\n' '{"type":"item.completed","item":{"type":"command_execution","command":"git diff -- src/navigation.ts"}}'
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
