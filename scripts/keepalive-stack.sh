#!/usr/bin/env bash
# Restart worker+tunnel if local health or public tunnel fails.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${WORKER_PORT:-8080}"
LOG_DIR="$ROOT/.tmp"
mkdir -p "$LOG_DIR"

if ! curl -sf "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) worker down — restarting stack" >>"$LOG_DIR/keepalive.log"
  exec bash "$ROOT/scripts/ensure-stack.sh"
fi

# If Vercel env points at a dead tunnel, ensure-stack will refresh it.
if command -v vercel >/dev/null 2>&1; then
  WORKER_URL=$(vercel env ls production --cwd "$ROOT" 2>/dev/null | awk '/LETSFG_WORKER_URL/ {print $2}' | head -1 || true)
  if [[ -n "$WORKER_URL" ]] && ! curl -sf -H "Bypass-Tunnel-Reminder: true" "${WORKER_URL}/health" >/dev/null 2>&1; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) tunnel down — restarting stack" >>"$LOG_DIR/keepalive.log"
    exec bash "$ROOT/scripts/ensure-stack.sh"
  fi
fi
