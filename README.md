# VidMind AI

Paste an Instagram reel or video post link and download it:

- **MP4** in every resolution Instagram offers (video and audio merged).
- **MP3** of just the audio.

Free, no sign-up. Downloads run on the server through a queue with live progress, then the file is handed to the browser.

The stack is React + Vite + Tailwind for the client and Express for the server, with yt-dlp and ffmpeg doing the downloading.

## Run locally

Requirements: Node 20.19+ and Python 3.10+.

```bash
npm run install:all                         # Node dependencies (root, server, client)
pip install -r server/requirements.txt      # yt-dlp
cp server/.env.example server/.env          # optional: adjust settings
npm run dev                                 # API on :5000, app on http://localhost:5173
```

## Deploy (Docker)

The image serves both the API and the built app from a single port.

```bash
docker build -t vidmind .
docker run -p 8080:8080 vidmind
```

On Render (see `render.yaml`), Railway, Fly.io or a VPS:

- Deploy from the Dockerfile. No secrets are required.
- Run **one instance**. Download jobs and rate limits are kept in memory.
- Set `CORS_ORIGIN` to your domain if the frontend is hosted elsewhere (e.g. on Vercel with `VITE_API_BASE_URL` pointing at the API). When the app and API share an origin, CORS isn't involved.
- yt-dlp stays current on its own: every build installs the newest release (a PyPI check busts the Docker cache), and the container upgrades it again in the background at startup. Check what's running at `GET /api/health/ytdlp`.

Serverless hosts (Vercel or Netlify functions) won't run the backend: it needs long-running processes and local disk. The frontend alone can be hosted there.

## Run publicly from a home PC (free)

To share the app from your own PC:

```powershell
npm run build
powershell -ExecutionPolicy Bypass -File scripts\start-public.ps1
```

This starts the app on port 8080 and opens a free Cloudflare quick tunnel (needs `cloudflared`: `winget install Cloudflare.cloudflared`). The public link is printed and saved to `%LOCALAPPDATA%\VidMind\public-url.txt`, together with the logs. The link changes whenever the tunnel restarts. For a permanent link, the script also updates `url.json` in the `vidmind-ai/vidmind-ai.github.io` repo, whose page (https://vidmind-ai.github.io) forwards visitors to the current tunnel and shows an offline notice when the PC is off. It works from a clone of that repo at `%LOCALAPPDATA%\VidMind\pages`. Run `npm run build` again after pulling new code, then rerun the script.

## API

| Method | Path | Notes |
|---|---|---|
| `POST` | `/api/instagram` `{ url }` | Reel / video post details and download options |
| `GET` | `/api/instagram/:code` | Same, by shortcode |
| `POST` | `/api/downloads` `{ videoId, qualityId }` | Starts a download (`qualityId`: e.g. `720p`, `best` or `audio`) |
| `GET` | `/api/downloads/:id` | Progress |
| `POST` | `/api/downloads/:id/cancel` | Cancel |
| `GET` | `/api/downloads/:id/file` | The finished file |
| `GET` | `/api/health/ytdlp` | yt-dlp / ffmpeg versions, auto-update status and memory (no secrets) |

## Configuration (`server/.env`)

| Variable | Default | Notes |
|---|---|---|
| `CORS_ORIGIN` | `*` | Comma-separated list of allowed origins |
| `RATE_LIMIT_PER_MINUTE` | `60` | Per-IP budget for API calls (progress polling isn't counted) |
| `MAX_CONCURRENT_DOWNLOADS` | `3` | Extra downloads wait in a queue |
| `MAX_VIDEO_DURATION_SECONDS` | `9000` | 2.5 hours |
| `DOWNLOAD_FILE_TTL_MINUTES` | `30` | Finished files are deleted after this |
| `YTDLP_AUTO_UPDATE` | `true` | Upgrade yt-dlp in the background at startup. Production on Linux only |
| `INSTAGRAM_COOKIES_B64` | – | Base64 of a Netscape cookies.txt from a spare Instagram account. Instagram sometimes refuses reels, or leaves out their audio, for anonymous cloud servers. Never logged |
| `INSTAGRAM_COOKIES_FILE` | – | Same, as a file path (read-only paths such as Render's `/etc/secrets/…` are fine) |
| `FFMPEG_DIR` | – | Folder with ffmpeg **and** ffprobe (the Docker image uses `/usr/bin`). Unset: the ffmpeg-static binary |
| `PYTHON_BIN` | `python` / `python3` | Python that has yt-dlp installed |

## Troubleshooting

- **Check the toolchain first**: `GET /api/health/ytdlp` shows the yt-dlp and ffmpeg versions and whether Instagram cookies are set (yes/no only). The server logs print the same at startup (`[ytdlp] startup: …`) and log yt-dlp's real error (`[yt-dlp] … failed`) whenever a request fails.
- **"Instagram didn't allow access to this reel"**: the post is private or login-only, or Instagram is limiting anonymous requests from your server. Set `INSTAGRAM_COOKIES_B64` (spare account, never your personal one).
- **"Instagram didn't send this reel's audio to our server"**: Instagram returned the reel without its audio stream (the lookup log line `[instagram] <code>: formats {...}` shows no `audio-only` entry). Every download is checked for audio, so no silent files are served. Logged-in cookies (`INSTAGRAM_COOKIES_B64`) usually restore the audio.
- **"Instagram refused to send this video"**: the download already retries once with an equivalent stream; if it keeps happening, redeploy to update yt-dlp.
