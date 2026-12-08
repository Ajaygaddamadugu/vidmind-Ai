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

# ---------- Runtime stage ----------
FROM node:22-bookworm-slim
# ffmpeg + ffprobe from the same Debian package: merging video + audio needs ffmpeg, and MP3 conversion
# needs ffprobe to read the audio codec (the ffmpeg-static npm binary has no ffprobe). FFMPEG_DIR below.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip ca-certificates ffmpeg \
 && rm -rf /var/lib/apt/lists/* \
 && ffmpeg -version | head -1 \
 && ffprobe -version | head -1

WORKDIR /app

# yt-dlp must stay current. A remote ADD is re-checked on every build, so this layer (and the
# pip install after it) is rebuilt whenever PyPI publishes a new yt-dlp, never served from a stale cache.
# The container also upgrades yt-dlp in the background at startup (YTDLP_AUTO_UPDATE).
ADD https://pypi.org/pypi/yt-dlp/json /tmp/yt-dlp-release.json
COPY server/requirements.txt server/
RUN pip3 install --no-cache-dir --break-system-packages -U -r server/requirements.txt \
 && rm /tmp/yt-dlp-release.json \
 && python3 -m yt_dlp --version

COPY --from=build /app/server/package.json server/
COPY --from=build /app/server/node_modules server/node_modules
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/client/dist client/dist

RUN mkdir -p server/downloads && chown -R node:node server/downloads

ENV NODE_ENV=production \
    PORT=8080 \
    PYTHON_BIN=python3 \
    FFMPEG_DIR=/usr/bin \
    TRUST_PROXY=true

USER node
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://localhost:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/dist/app.js"]
