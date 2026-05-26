FROM node:20-bookworm

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-pip python3-venv \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev 2>/dev/null || npm install --omit=dev

COPY lib ./lib
COPY worker ./worker
COPY scripts/install-letsfg.sh scripts/letsfg-headless-patch.py ./scripts/

RUN chmod +x scripts/install-letsfg.sh && ./scripts/install-letsfg.sh

ENV LETSFG_BIN=/app/.venv-letsfg/bin/letsfg
ENV GOWILD_DB_PATH=/data/gowild.sqlite
ENV BOOSTED_BROWSER_VISIBLE=0
ENV BOOSTED_ALLOW_BROWSERS=1
ENV NODE_ENV=production

RUN mkdir -p /data

EXPOSE 8080
CMD ["node", "worker/server.js"]
