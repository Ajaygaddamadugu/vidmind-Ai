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

  DOWNLOAD_DIR: path.resolve(serverRoot, process.env.DOWNLOAD_DIR || 'downloads'),
  CLIENT_DIST_DIR: path.resolve(serverRoot, process.env.CLIENT_DIST_DIR || '../client/dist'),

  PYTHON_BIN: process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3'),
  // Folder containing ffmpeg AND ffprobe (the Docker image uses Debian's /usr/bin). Empty = ffmpeg-static.
  FFMPEG_DIR: process.env.FFMPEG_DIR || '',
  // Upgrade yt-dlp from PyPI in the background at startup. Production on Linux only.
  YTDLP_AUTO_UPDATE: process.env.YTDLP_AUTO_UPDATE !== 'false',
  // Instagram often requires a logged-in session, especially from cloud IPs (spare account; never logged).
  // Base64 of a Netscape cookies.txt (preferred on hosts without secret files), or a path to one.
  INSTAGRAM_COOKIES_B64: process.env.INSTAGRAM_COOKIES_B64 || '',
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
