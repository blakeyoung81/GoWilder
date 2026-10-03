#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VENV="${ROOT}/.venv-letsfg"

python3 -m venv "$VENV"
"${VENV}/bin/pip" install --upgrade pip
"${VENV}/bin/pip" install 'letsfg>=2026.5.0'
"${VENV}/bin/pip" install curl_cffi  # Chrome-TLS Frontier fetches (lib/frontierFaresHttp.js)
"${VENV}/bin/playwright" install chromium
if command -v playwright >/dev/null 2>&1; then
  playwright install-deps chromium || true
fi

SITE=$("${VENV}/bin/python" -c "import site; print(site.getsitepackages()[0])")
cp "${ROOT}/scripts/letsfg-headless-patch.py" "${SITE}/_letsfg_headless_patch.py"
printf 'import _letsfg_headless_patch\n' > "${SITE}/_letsfg_headless_patch.pth"

echo "LetsFG installed: ${VENV}/bin/letsfg"
