# VidMind AI

Paste a YouTube link and get:

- **Downloads**: MP4 from 240p up to 4K, or MP3. You can include English subtitles (plus the original language) as tracks inside the file.
- **An English transcript from any language**: real English captions are used first. If there are none, YouTube's own translation is tried, and if that isn't available, the captions are translated with AI. Every timestamp is kept.
- **A summary**: key takeaways and chapters you can click to jump the player.
- **Chat with the video**: answers stream in, are grounded in the transcript, and include clickable timestamps and sources.
- **Instagram reels**: switch to the Instagram tab (or just paste a reel link) to download public reels and video posts as MP4 or MP3. Instagram is download-only.

The stack is React + Vite + Tailwind for the client and Express + SQLite for the server, with yt-dlp, youtube-transcript-api, ffmpeg and NVIDIA NIM for the AI features.

## Run locally

Requirements: Node 20.19+ and Python 3.10+.

```bash
npm run install:all                         # Node dependencies (root, server, client)
pip install -r server/requirements.txt      # yt-dlp + youtube-transcript-api
cp server/.env.example server/.env          # then put your NVIDIA_API_KEY in it
npm run dev                                 # API on :5000, app on http://localhost:5173
```

## Deploy (Docker)

The image serves both the API and the built app from a single port.

```bash
docker build -t vidmind .
docker run -p 8080:8080 -e NVIDIA_API_KEY=... -v vidmind-db:/app/server/db vidmind
```

On Railway, Render, Fly.io or a VPS:

- Deploy from the Dockerfile and set `NVIDIA_API_KEY`.
- Attach a **persistent volume** at `/app/server/db`.
- Run **one instance**. Download jobs and rate limits are kept in memory.
- Set `CORS_ORIGIN` to your domain if the frontend is hosted elsewhere. When the app and API share an origin, CORS isn't involved.
- yt-dlp stays current on its own: every build installs the newest release (a PyPI check busts the Docker cache), and the container upgrades it again in the background at startup. Check what's running at `GET /api/health/ytdlp`.

### How YouTube works on a cloud host

YouTube needs more than yt-dlp from a data-center IP. The image layers it:

1. **yt-dlp + yt-dlp-ejs + a JS runtime.** YouTube's player challenges are solved by `yt-dlp-ejs` running in Node 22 (`--js-runtimes node`). Without them most formats go missing ("No video formats found").
2. **PO Tokens.** The `bgutil-ytdlp-pot-provider` plugin generates Proof-of-Origin tokens. It runs in *script* mode by default (started only when a token is needed), because the resident HTTP server pushed a 512 MB instance over its limit. Turn it off with `YTDLP_POT_ENABLED=false`.
3. **Memory guards for 512 MB.** The JS challenge solver's heap is capped (`YTDLP_JS_HEAP_MB`), and only `YTDLP_MAX_PROCESSES` YouTube extractions run at once; a download frees its slot once the transfer starts.
4. **Last resort:** cookies from a throwaway account (`YTDLP_COOKIES_B64`) or a proxy (`YTDLP_PROXY`), for YouTube calls only.

Serverless hosts (Vercel or Netlify functions) won't work: the server needs long-running processes and local disk.

## Run publicly from a home PC (free)

YouTube blocks most cloud/data-center IPs, but not home internet. To share the app from your own PC:

```powershell
npm run build
powershell -ExecutionPolicy Bypass -File scripts\start-public.ps1
```

This starts the app on port 8080 and opens a free Cloudflare quick tunnel (needs `cloudflared`: `winget install Cloudflare.cloudflared`). The public link is printed and saved to `%LOCALAPPDATA%\VidMind\public-url.txt`, together with the logs. The link changes whenever the tunnel restarts. For a permanent link, the script also updates `url.json` in the `vidmind-ai/vidmind-ai.github.io` repo, whose page (https://vidmind-ai.github.io) forwards visitors to the current tunnel and shows an offline notice when the PC is off. It works from a clone of that repo at `%LOCALAPPDATA%\VidMind\pages`. Run `npm run build` again after pulling new code, then rerun the script.

## Configuration (`server/.env`)

| Variable | Default | Notes |
|---|---|---|
| `NVIDIA_API_KEY` | – | Required for summary, chat and translation |
| `NVIDIA_LLM_MODEL` | `nvidia/nemotron-3.5-lightning-30b-a3b` | Must be a model your key can use (`GET https://integrate.api.nvidia.com/v1/models`) |
| `NVIDIA_EMBEDDING_MODEL` | `nvidia/nemotron-3.5-embed-1b` | Changing it triggers a rebuild of the stored embeddings |
| `NVIDIA_TRANSLATE_MODEL` | same as LLM | Optional separate model for translation |
| `CORS_ORIGIN` | `*` | Comma-separated list of allowed origins |
| `RATE_LIMIT_PER_MINUTE` | `60` | Per-IP budget for API calls (status polling isn't counted) |
| `MAX_CONCURRENT_DOWNLOADS` | `3` | Extra downloads wait in a queue |
| `MAX_VIDEO_DURATION_SECONDS` | `9000` | 2.5 hours |
| `DOWNLOAD_FILE_TTL_MINUTES` | `30` | Finished files are deleted after this |
| `YTDLP_JS_RUNTIME` | `node` | JS runtime yt-dlp uses for YouTube's player challenges (Node >= 22). Without one, most formats are missing |
| `YTDLP_AUTO_UPDATE` | `true` | Upgrade yt-dlp (and its matching yt-dlp-ejs) in the background at startup. Production on Linux only |
| `YTDLP_POT_ENABLED` | `true` | PO Token provider for flagged cloud IPs. `false` turns it off |
| `YTDLP_POT_MODE` | `script` | `script` starts the provider per token (fits 512 MB); `http` keeps a server on 127.0.0.1:4416 (faster, ~120 MB more) |
| `BGUTIL_SERVER_DIR` | – | The provider's `server/` folder. The Docker image sets it to `/opt/bgutil/server` |
| `YTDLP_JS_HEAP_MB` | `160` | Heap cap for the Node processes yt-dlp starts. 96 crashed the solver in testing; `0` = no cap |
| `YTDLP_MAX_PROCESSES` | `2` | YouTube extractions at once (Render: `1`). Each briefly needs ~300 MB |
| `YTDLP_COOKIES_B64` | – | Last resort: base64 of a Netscape cookies.txt from a throwaway account. YouTube calls only; never logged |
| `YTDLP_COOKIES_FILE` | – | Same, as a file path (read-only paths such as Render's `/etc/secrets/…` are fine) |
| `YTDLP_PROXY` | – | Last resort: proxy for YouTube calls (`http://user:pass@host:port`). `YOUTUBE_PROXY_URL` still works |
| `INSTAGRAM_COOKIES_FILE` | – | cookies.txt from a logged-in Instagram session. Instagram often blocks anonymous requests from cloud servers |
| `PYTHON_BIN` | `python` / `python3` | Python that has the requirements installed |

## Troubleshooting

- **Check the toolchain first**: `GET /api/health/ytdlp` shows the yt-dlp / yt-dlp-ejs versions, the JS runtime, the PO Token provider, whether cookies or a proxy are set (yes/no only) and memory use. The server logs print the same at startup (`[ytdlp] startup: …`) and log yt-dlp's real error (`[yt-dlp] … failed`) whenever a request fails.
- **"didn't return any downloadable formats"** (logs: `No video formats found`): usually a YouTube change. Redeploy (pulls the newest yt-dlp) and check `/api/health/ytdlp` shows a current version with `yt-dlp-ejs` and a JS runtime.
- **Downloads fail with "YouTube refused to send this stream"**: the download already retries with an equivalent stream once; if it keeps happening, redeploy to update yt-dlp.
- **"YouTube is temporarily blocking requests from this server"** (logs show `Failed to extract any player response` or `Sign in to confirm you're not a bot`): this is common on cloud IPs. Check `/api/health/ytdlp` shows the PO Token provider installed and enabled; if it still happens, set `YTDLP_COOKIES_B64` (see below) or `YTDLP_PROXY` (a residential proxy).
- **Instagram says "didn't share this post with us"**: the post is private, or Instagram is limiting anonymous requests from your server. Set `INSTAGRAM_COOKIES_FILE` (use a spare account).
- **"The configured AI model … is not available"**: NVIDIA retired the model. Pick a current one from the `/v1/models` list.

### Making `YTDLP_COOKIES_B64` (last resort)

Only if YouTube still blocks the server with the PO Token provider on. Cookies make requests look like a signed-in user.

1. Create or use a **throwaway Google account**, never your personal one. YouTube can flag or suspend accounts used from servers.
2. In Chrome, open an **Incognito window**, sign in to youtube.com with that account, then go to `https://www.youtube.com/robots.txt` in the same tab.
3. Export cookies with the "Get cookies.txt LOCALLY" extension (allowed in Incognito), format **Netscape**. Check the file contains `SID` / `LOGIN_INFO` rows.
4. **Close the Incognito window** right away, so YouTube doesn't rotate that session.
5. Base64-encode the file without line breaks, outside the project folder:
   - PowerShell: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("$HOME\Downloads\www.youtube.com_cookies.txt")) | Set-Clipboard`
   - Linux/macOS: `base64 -w0 cookies.txt` (macOS: `base64 -i cookies.txt`)
6. In Render → service → **Environment**, add `YTDLP_COOKIES_B64` and paste the value. Save and redeploy, then delete the local files.

Risks: cookies expire or get invalidated (repeat the steps when `/api/health/ytdlp` still says `cookies: true` but YouTube blocks again), and the account can get flagged. Anyone with the value can use that account, so never commit it or paste it into chats.
