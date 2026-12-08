# ---------- Build stage: compile server + client ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app

COPY server/package*.json server/
COPY client/package*.json client/
RUN npm ci --prefix server --no-audit --no-fund && npm ci --prefix client --no-audit --no-fund

COPY server server
COPY client client
RUN npm run build --prefix server \
 && npm run build --prefix client \
 && npm prune --omit=dev --prefix server --no-audit --no-fund

# ---------- PO Token provider: bgutil-ytdlp-pot-provider HTTP server ----------
# Must match the plugin version pinned in server/requirements.txt.
FROM node:22-bookworm-slim AS pot
ARG BGUTIL_VERSION=2.0.2
ADD https://github.com/Brainicism/bgutil-ytdlp-pot-provider/archive/refs/tags/${BGUTIL_VERSION}.tar.gz /tmp/bgutil.tar.gz
WORKDIR /opt/bgutil
RUN tar -xzf /tmp/bgutil.tar.gz --strip-components=1 \
 && cd server \
 && npm ci --no-audit --no-fund \
 && npx tsc \
 && npm prune --omit=dev --no-audit --no-fund

# ---------- Runtime stage ----------
FROM node:22-bookworm-slim
# Node 22 (>= 22 required) doubles as yt-dlp's JS runtime for YouTube's challenges (--js-runtimes node),
# so no Deno. ffmpeg comes from the ffmpeg-static npm package in server/node_modules.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# yt-dlp must stay current. A remote ADD is re-checked on every build, so this layer (and the
# pip install after it) is rebuilt whenever PyPI publishes a new yt-dlp, never served from a stale cache.
# The container also upgrades yt-dlp in the background at startup (YTDLP_AUTO_UPDATE).
ADD https://pypi.org/pypi/yt-dlp/json /tmp/yt-dlp-release.json
COPY server/requirements.txt server/
RUN pip3 install --no-cache-dir --break-system-packages -U -r server/requirements.txt \
 && rm /tmp/yt-dlp-release.json \
 && python3 -c "import yt_dlp_ejs, yt_dlp_plugins.extractor" \
 && python3 -m yt_dlp --version

COPY --from=pot /opt/bgutil/server /opt/bgutil/server
COPY --from=build /app/server/package.json server/
COPY --from=build /app/server/node_modules server/node_modules
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/client/dist client/dist

RUN mkdir -p server/db server/downloads && chown -R node:node server/db server/downloads

ENV NODE_ENV=production \
    PORT=8080 \
    PYTHON_BIN=python3 \
    TRUST_PROXY=true \
    BGUTIL_SERVER_DIR=/opt/bgutil/server

USER node
EXPOSE 8080
# Mount a persistent volume at /app/server/db so the cache (transcripts, summaries, chats) survives redeploys.
# (No VOLUME instruction: some hosts reject it, and `docker run -v` works without it.)

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://localhost:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/dist/app.js"]
