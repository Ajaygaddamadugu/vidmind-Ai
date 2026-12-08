import dotenv from 'dotenv';
import path from 'path';

// Load environment variables from .env in the server root directory
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const serverRoot = path.resolve(__dirname, '../../');

function int(name: string, fallback: number): number {
  const value = parseInt(process.env[name] || '', 10);
  return Number.isFinite(value) ? value : fallback;
}

export const env = {
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: int('PORT', 5000),

  NVIDIA_API_KEY: process.env.NVIDIA_API_KEY || '',
  NVIDIA_LLM_MODEL: process.env.NVIDIA_LLM_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b',
  NVIDIA_TRANSLATE_MODEL:
    process.env.NVIDIA_TRANSLATE_MODEL || process.env.NVIDIA_LLM_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b',
  NVIDIA_EMBEDDING_MODEL: process.env.NVIDIA_EMBEDDING_MODEL || 'nvidia/nemotron-3.5-embed-1b',
  // Reasoning models (e.g. Nemotron) "think" before answering — slow and unnecessary here.
  NVIDIA_DISABLE_THINKING: process.env.NVIDIA_DISABLE_THINKING !== 'false',

  DOWNLOAD_DIR: path.resolve(serverRoot, process.env.DOWNLOAD_DIR || 'downloads'),
  DATABASE_URL: path.resolve(serverRoot, process.env.DATABASE_URL || 'db/vidmind.sqlite'),
  CLIENT_DIST_DIR: path.resolve(serverRoot, process.env.CLIENT_DIST_DIR || '../client/dist'),

  PYTHON_BIN: process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3'),
  // Node is always present (it runs this server); set to '' to fall back to yt-dlp's default (deno).
  YTDLP_JS_RUNTIME: process.env.YTDLP_JS_RUNTIME ?? 'node',
  // Upgrade yt-dlp (+ its matching yt-dlp-ejs) from PyPI in the background at startup. Production only.
  YTDLP_AUTO_UPDATE: process.env.YTDLP_AUTO_UPDATE !== 'false',
  // Memory guards for small instances. yt-dlp starts a Node process to solve YouTube's JS challenge
  // (~290 MB uncapped); 160 MB heap measured safe, 96 MB crashed. 0 = no cap.
  YTDLP_JS_HEAP_MB: int('YTDLP_JS_HEAP_MB', 160),
  // How many YouTube extractions (lookups, caption fetches, the start of each download) may run at once;
  // each briefly needs ~300 MB. Extras wait in line. A download frees its slot once the transfer starts.
  YTDLP_MAX_PROCESSES: Math.max(1, int('YTDLP_MAX_PROCESSES', 2)),

  // PO Token provider (bgutil-ytdlp-pot-provider), for flagged cloud IPs.
  YTDLP_POT_ENABLED: process.env.YTDLP_POT_ENABLED !== 'false',
  // 'script' (default): yt-dlp starts the generator only when it needs a token. No resident process,
  // so it fits 512 MB (the always-on 'http' server measured ~120 MB and pushed peaks to ~550 MB).
  // 'http': a resident server on 127.0.0.1:BGUTIL_PORT; faster, for instances with more memory.
  YTDLP_POT_MODE: process.env.YTDLP_POT_MODE === 'http' ? ('http' as const) : ('script' as const),
  BGUTIL_SERVER_DIR: process.env.BGUTIL_SERVER_DIR || '', // the provider's server/ folder; set in the Docker image
  BGUTIL_PORT: int('BGUTIL_PORT', 4416),

  // Last-resort fallbacks for YouTube only (never logged):
  // base64 of a Netscape cookies.txt (preferred on hosts without secret files), or a path to one.
  YTDLP_COOKIES_B64: process.env.YTDLP_COOKIES_B64 || '',
  YTDLP_COOKIES_FILE: process.env.YTDLP_COOKIES_FILE || '',
  // Proxy URL (http://user:pass@host:port). YOUTUBE_PROXY_URL is the older name and still works.
  YTDLP_PROXY: process.env.YTDLP_PROXY || process.env.YOUTUBE_PROXY_URL || '',

  // Instagram often requires a logged-in session, especially from cloud IPs.
  INSTAGRAM_COOKIES_FILE: process.env.INSTAGRAM_COOKIES_FILE || '',

  CORS_ORIGIN: (process.env.CORS_ORIGIN || '*')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  TRUST_PROXY: process.env.TRUST_PROXY === 'true',

  RATE_LIMIT_PER_MINUTE: int('RATE_LIMIT_PER_MINUTE', 60),
  MAX_CONCURRENT_DOWNLOADS: int('MAX_CONCURRENT_DOWNLOADS', 3),
  MAX_VIDEO_DURATION_SECONDS: int('MAX_VIDEO_DURATION_SECONDS', 9000), // 2.5 hours
  DOWNLOAD_FILE_TTL_MINUTES: int('DOWNLOAD_FILE_TTL_MINUTES', 30),
};

export const isProduction = env.NODE_ENV === 'production';
