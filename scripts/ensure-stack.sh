#!/usr/bin/env bash
# Start LetsFG worker + public tunnel, then point Vercel LETSFG_WORKER_URL at it.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
PORT="${WORKER_PORT:-8080}"
LOG_DIR="${ROOT}/.tmp"
mkdir -p "$LOG_DIR"

if [[ ! -f node_modules/mime-db/db.json ]]; then
  echo "Repairing node_modules…"
  rm -rf node_modules
  npm ci
fi

if [[ ! -x .venv-letsfg/bin/letsfg ]]; then
  echo "Installing LetsFG (first run may take several minutes)…"
  bash scripts/install-letsfg.sh
fi

# Stop prior worker/tunnel on this port
for pid in $(lsof -ti ":${PORT}" 2>/dev/null || true); do kill "$pid" 2>/dev/null || true; done
pkill -f "cloudflared tunnel --url http://127.0.0.1:${PORT}" 2>/dev/null || true
sleep 1

export PORT="$PORT"
export GOWILD_DB_PATH="${GOWILD_DB_PATH:-$ROOT/data/gowild-worker.sqlite}"
export BOOSTED_BROWSER_VISIBLE=0
export BOOSTED_ALLOW_BROWSERS=1

nohup node worker/server.js >>"$LOG_DIR/worker.log" 2>&1 &
echo $! >"$LOG_DIR/worker.pid"
for _ in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:${PORT}/health" >/dev/null; then break; fi
  sleep 0.5
done
curl -sf "http://127.0.0.1:${PORT}/health" >/dev/null || { echo "Worker failed to start. See $LOG_DIR/worker.log"; exit 1; }

nohup npx --yes cloudflared tunnel --url "http://127.0.0.1:${PORT}" >>"$LOG_DIR/tunnel.log" 2>&1 &
echo $! >"$LOG_DIR/tunnel.pid"
TUNNEL_URL=""
for _ in $(seq 1 60); do
  TUNNEL_URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG_DIR/tunnel.log" 2>/dev/null | head -1 || true)
  [[ -n "$TUNNEL_URL" ]] && break
  sleep 1
done
if [[ -z "$TUNNEL_URL" ]]; then
  echo "Tunnel URL not found. See $LOG_DIR/tunnel.log"
  exit 1
fi

if command -v vercel >/dev/null 2>&1; then
  vercel env rm LETSFG_WORKER_URL production -y 2>/dev/null || true
  printf '%s' "$TUNNEL_URL" | vercel env add LETSFG_WORKER_URL production --cwd "$ROOT" >/dev/null
  vercel deploy --prod --yes --cwd "$ROOT" >/dev/null 2>&1 || true
  echo "Vercel LETSFG_WORKER_URL → $TUNNEL_URL"
fi

echo "Worker:  http://127.0.0.1:${PORT}/health"
echo "Public:  $TUNNEL_URL/health"
echo "Logs:    $LOG_DIR/worker.log  $LOG_DIR/tunnel.log"
