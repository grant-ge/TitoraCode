# Debug smoke only. Exercise real pipes and process lifecycle without using an account.
set -eu
prompt=$(cat)
id=0e3eeda3-ab24-4bca-a56e-155441bf4511
case "$prompt" in
  "second") case " $* " in *"resume $id "*) ;; *) exit 9 ;; esac ;;
  "network") test "$(/usr/bin/curl -qfsS --max-time 3 http://exit.test/ip)" = 198.51.100.2 || exit 8 ;;
  "stall") sleep 60; exit 1 ;;
  "fail") exit 2 ;;
  "oversize") awk 'BEGIN {for(i=0;i<1100000;i++) printf "x"}'; exit 1 ;;
esac
if [ "$0" = claude ]; then
  echo "{\"type\":\"system\",\"session_id\":\"$id\"}"
  echo '{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"Claude "}}}'
  echo '{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"测试"}}}'
  echo '{"type":"result","subtype":"success","result":"Claude 测试"}'
else
  echo "{\"type\":\"thread.started\",\"thread_id\":\"$id\"}"
  echo '{"type":"item.completed","item":{"type":"agent_message","text":"Codex 测试"}}'
  echo '{"type":"turn.completed"}'
fi
