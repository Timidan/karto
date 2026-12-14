#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077

if [[ ${1:-} == start ]]; then
  echo "Karto Fiber nodes now live on LuxVPS. Laptop startup is disabled." >&2
  exit 1
fi

root="$(cd -- "$(dirname -- "$0")/.." && pwd -P)/data/fiber-testnet"
fnn="$root/bin/fnn"

# A stale PID must never stop another process, including another fnn.
running() {
  [[ $pid =~ ^[1-9][0-9]*$ && /proc/$pid/exe -ef $fnn ]] &&
    grep -Fzxq -- "$dir" "/proc/$pid/cmdline"
}

node_info() {
  local version pubkey channels
  read -r version pubkey channels < <(
    curl -q -fs --noproxy '*' --max-time 3 "http://127.0.0.1:$port" \
      -H 'Content-Type: application/json' \
      --data '{"jsonrpc":"2.0","id":1,"method":"node_info","params":[]}' |
      jq -er '.result | select(.version and .pubkey and .channel_count) |
              [.version, .pubkey, .channel_count] | @tsv'
  ) || return 1
  printf '%s 127.0.0.1:%s version=%s pubkey=%s channels=%d\n' \
    "$name" "$port" "$version" "$pubkey" "$channels"
}

rc=0
for name in merchant payer visitor; do
  case $name in
    merchant) port=8237 ;;
    payer)    port=8247 ;;
    visitor)  port=8257 ;;
  esac
  dir="$root/nodes/$name"
  pidfile="$root/$name.pid"
  log="$root/$name.log"
  pid=''
  if [[ -s $pidfile ]]; then pid=$(<"$pidfile"); fi
  case ${1:-} in
    stop)
      if running; then
        kill -TERM "$pid"
        for ((i=0; i<30; i++)); do
          running || break
          sleep 1
        done
        if running; then
          echo "$name is still running (PID $pid)" >&2
          rc=1
          continue
        fi
      elif node_info >/dev/null; then
        echo "$name RPC is live but its PID cannot be verified from this shell" >&2
        rc=1
        continue
      fi
      rm -f -- "$pidfile"
      echo "$name stopped"
      ;;
    status)
      if ! node_info; then
        if running; then echo "$name RPC unavailable"; else echo "$name stopped"; fi
        rc=1
      fi
      ;;
    *) echo "Usage: $0 stop|status" >&2; exit 2 ;;
  esac
done
exit "$rc"
