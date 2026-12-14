#!/usr/bin/env bash
# Local Fiber testnet. The API reads sandbox credentials from .env.local when present.
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")/.."
pidfile=data/live-api.pid
log=data/live-api.log
pid=''
if [[ -s $pidfile ]]; then pid=$(<"$pidfile"); fi

running() {
  [[ $pid =~ ^[1-9][0-9]*$ && /proc/$pid/cwd -ef . ]] &&
    grep -Fxq karto-live "/proc/$pid/comm"
}

healthy() {
  curl -q -fs --noproxy '*' --max-time 4 http://127.0.0.1:3110/api/health |
    jq -e '.fiberMode == "fiber_live" and (.providerMode == "provider_sim" or .providerMode == "vtpass_sandbox") and .asset == "CKB"' >/dev/null
}

case ${1:-} in
  start)
    if ! running; then
      if healthy; then
        echo "Live API is already responding but its PID cannot be verified" >&2
        exit 1
      fi
      mkdir -p data
      # Unset limits must fall through to .env.local, then config() defaults.
      limits=()
      if [[ -v DEMO_MAX_CKB ]]; then limits+=("DEMO_MAX_CKB=$DEMO_MAX_CKB"); fi
      if [[ -v DEMO_DAILY_CKB ]]; then limits+=("DEMO_DAILY_CKB=$DEMO_DAILY_CKB"); fi
      setsid nohup env -i PATH="$PATH" PORT=3110 \
        FIBER_MODE=live FIBER_CURRENCY=Fibt DEMO_QUOTE_UNITS=100000000 \
        "${limits[@]}" \
        node --title=karto-live --experimental-strip-types backend/src/main.ts \
        </dev/null >>"$log" 2>&1 &
      pid=$!
      printf '%s\n' "$pid" > "$pidfile"
    fi
    for ((i=0; i<30; i++)); do
      if running && healthy; then
        echo "Karto live API ready on http://127.0.0.1:3110 (PID $pid)"
        exit 0
      fi
      kill -0 "$pid" 2>/dev/null || break
      sleep 1
    done
    echo "Live API unavailable. Check $log" >&2
    exit 1
    ;;
  stop)
    if running; then
      kill -TERM "$pid"
      for ((i=0; i<20; i++)); do
        running || break
        sleep 1
      done
      if running; then echo "Live API still running (PID $pid)" >&2; exit 1; fi
    elif healthy; then
      echo "Live API PID cannot be verified from this shell" >&2
      exit 1
    fi
    rm -f -- "$pidfile"
    echo "Karto live API stopped"
    ;;
  *) echo "Usage: $0 start|stop" >&2; exit 2 ;;
esac
