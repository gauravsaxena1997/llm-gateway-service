#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != Linux || "$(nproc)" != 2 ]]; then
  echo 'Use a Linux environment with two CPUs' >&2
  exit 1
fi

cd "$(dirname "$0")/../../.."
work=$(mktemp -d)
pids=()
trap 'if (( ${#pids[@]} )); then kill "${pids[@]}" 2>/dev/null || true; fi; rm -rf "$work"' EXIT
start() {
  "$@" >"$work/proc-${#pids[@]}.log" 2>&1 &
  pids+=("$!")
}
probe() {
  for _ in {1..100}; do
    if curl -fsS "$1" >/dev/null 2>&1; then return; fi
    sleep 0.1
  done
  cat "$work"/proc-*.log >&2
  return 1
}
rss() { awk '/^VmRSS:/ {print $2+0}' "/proc/$1/status" 2>/dev/null || true; }
cpu() { awk '{print $14+$15}' "/proc/$1/stat"; }

start node services/assistant/tests/fixture-knowledge.mjs
start node services/assistant/tests/mock-provider.mjs
start env GATEWAY_CLIENT_IDS=ASSISTANT GATEWAY_CLIENT_SECRET_ASSISTANT=fixture-gateway-key \
  ASSISTANT_GATEWAY_CLIENT_ID=ASSISTANT OPENAI_API_KEY_VIVAHVERSE=fixture \
  ASSISTANT_OPENAI_TEST_BASE_URL=http://127.0.0.1:4213/v1 PORT=4211 \
  OLLAMA_CLOUD_TRANSPORT=local-daemon OLLAMA_LOCAL_BASE_URL=http://127.0.0.1:4213/api node dist/server.js
probe http://127.0.0.1:4211/health/ready
gateway=${pids[2]}
baseline=$(rss "$gateway")
cold_start=$(date +%s%3N)

secret=fixture-assistant-credential-for-local-benchmark
subscribers='{"VIVAHVERSE":{"secret":"'$secret'","knowledgeUrl":"http://127.0.0.1:4210/","origin":"http://127.0.0.1:4210"},"PORTFOLIO":{"secret":"'$secret'","knowledgeUrl":"http://127.0.0.1:4210/","origin":"http://127.0.0.1:4210"}}'
start env ASSISTANT_SUBSCRIBERS_JSON="$subscribers" ASSISTANT_SQLITE_PATH="$work/assistant.sqlite" \
  ASSISTANT_GATEWAY_URL=http://127.0.0.1:4211 ASSISTANT_GATEWAY_CLIENT_ID=ASSISTANT \
  ASSISTANT_GATEWAY_CLIENT_SECRET=fixture-gateway-key "${ASSISTANT_PYTHON:-python3}" -m uvicorn \
  app:app --app-dir services/assistant --host 127.0.0.1 --port 4212 --no-access-log
assistant=${pids[3]}
probe http://127.0.0.1:4212/health
echo "assistant_cold_start_ms=$(( $(date +%s%3N) - cold_start ))"
echo "gateway_baseline_rss_kib=$baseline assistant_idle_rss_kib=$(rss "$assistant")"
initial_cpu=$(( $(cpu "$assistant") + $(cpu "$gateway") ))
start env ASSISTANT_SMOKE_SECRET="$secret" ASSISTANT_SMOKE_GATEWAY_SECRET=fixture-gateway-key ASSISTANT_MOCK_STATE_URL=http://127.0.0.1:4213/state \
  "${ASSISTANT_PYTHON:-python3}" services/assistant/tests/smoke.py
test_pid=${pids[4]}
peak=0
peak_fds=0
health_max_ms=0
while kill -0 "$test_pid" 2>/dev/null; do
  gateway_rss=$(rss "$gateway")
  assistant_rss=$(rss "$assistant")
  total=$((gateway_rss+assistant_rss))
  if ((total > peak)); then peak=$total; fi
  fds=$(find "/proc/$gateway/fd" "/proc/$assistant/fd" -mindepth 1 -maxdepth 1 | wc -l)
  if ((fds > peak_fds)); then peak_fds=$fds; fi
  check=$(date +%s%3N)
  curl -fsS --max-time 1 http://127.0.0.1:4211/health/ready >/dev/null
  health_ms=$(( $(date +%s%3N) - check ))
  if ((health_ms > health_max_ms)); then health_max_ms=$health_ms; fi
  sleep 0.1
done
if ! wait "$test_pid"; then cat "$work"/proc-*.log >&2; exit 1; fi
cat "$work"/proc-4.log
echo "peak_combined_rss_kib=$peak added_peak_rss_kib=$((peak-baseline)) peak_open_fds=$peak_fds"
echo "recovered_combined_rss_kib=$(( $(rss "$assistant") + $(rss "$gateway") )) max_gateway_readiness_ms=$health_max_ms"
echo "cpu_ticks=$(( $(cpu "$assistant") + $(cpu "$gateway") - initial_cpu )) ticks_per_second=$(getconf CLK_TCK)"
installed=$(du -ck services/assistant "$("${ASSISTANT_PYTHON:-python3}" -c 'import sys; print(sys.prefix)')" "$work" | tail -1 | awk '{print $1}')
echo "assistant_files_state_logs_kib=$installed"
test "$installed" -lt 1048576
du -ck "$work"/assistant.sqlite* | tail -1 | awk '{print "sqlite_state_kib=" $1}'
test "$((peak-baseline))" -lt 358400
