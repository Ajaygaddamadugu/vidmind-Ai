import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { env } from '../config/env';

export interface PythonResult {
  stdout: string;
  stderr: string;
}

/**
 * Runs the configured Python interpreter with the given args (no shell).
 */
export function runPython(
  args: string[],
  timeoutMs = 120_000,
  maxBufferMb = 50,
  extraEnv: Record<string, string> = {}
): Promise<PythonResult> {
  return new Promise((resolve, reject) => {
    execFile(
      env.PYTHON_BIN,
      args,
      { maxBuffer: maxBufferMb * 1024 * 1024, timeout: timeoutMs, windowsHide: true, env: { ...ytdlpChildEnv(), ...extraEnv } },
      (error, stdout, stderr) => {
        if (error) {
          const err = error as NodeJS.ErrnoException & { killed?: boolean };
          const detail = err.code === 'ENOENT' ? `ENOENT: python not found (${env.PYTHON_BIN})` : stderr || err.message;
          return reject(Object.assign(new Error(detail), { stderr: detail, timedOut: !!err.killed }));
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

/**
 * Environment for Python / yt-dlp children. NODE_OPTIONS reaches the Node process yt-dlp starts to solve
 * YouTube's JS challenge, capping its heap so it fits a 512 MB instance. Express itself is unaffected.
 */
export function ytdlpChildEnv(): NodeJS.ProcessEnv {
  if (!env.YTDLP_JS_HEAP_MB) return process.env;
  const cap = `--max-old-space-size=${env.YTDLP_JS_HEAP_MB}`;
  return { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, cap].filter(Boolean).join(' ') };
}

// ---------------------------------------------------------------------------
// Concurrency: each YouTube yt-dlp process can briefly need ~300 MB (Python + the JS challenge solver),
// so only YTDLP_MAX_PROCESSES run at once; the rest wait in line instead of running the instance out of memory.
// ---------------------------------------------------------------------------

let activeYoutube = 0;
const waitingYoutube: Array<() => void> = [];

/** Waits for a free slot; call the returned function exactly once when the process has finished. */
export async function acquireYoutubeSlot(): Promise<() => void> {
  if (activeYoutube >= env.YTDLP_MAX_PROCESSES) {
    await new Promise<void>((resolve) => waitingYoutube.push(resolve));
  } else {
    activeYoutube++;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = waitingYoutube.shift();
    if (next) next(); // hand the slot straight to the next caller
    else activeYoutube--;
  };
}

export function youtubeSlotStats() {
  return { running: activeYoutube, waiting: waitingYoutube.length, max: env.YTDLP_MAX_PROCESSES };
}

/** runPython for a YouTube yt-dlp call, inside a concurrency slot. */
export async function runYoutubeYtdlp(args: string[], timeoutMs: number): Promise<PythonResult> {
  const release = await acquireYoutubeSlot();
  try {
    return await runPython(args, timeoutMs);
  } finally {
    release();
  }
}

// ---------------------------------------------------------------------------
// Cookies: yt-dlp writes cookies back to the file when it exits, and secret mounts (e.g. Render's
// /etc/secrets) are read-only, so yt-dlp always gets a private, owner-only copy. Contents are never logged.
// ---------------------------------------------------------------------------

const cookieFiles = new Map<string, string>();

function writePrivate(name: string, contents: string | Buffer): string {
  const file = path.join(os.tmpdir(), `vidmind_${process.pid}_${name}`);
  fs.writeFileSync(file, contents, { mode: 0o600 });
  fs.chmodSync(file, 0o600); // mode is ignored if the file already existed
  return file;
}

function looksLikeNetscapeCookies(text: string): boolean {
  return /^# (Netscape )?HTTP Cookie File/m.test(text) || /^[^#\s][^\t\n]*\t(TRUE|FALSE)\t/m.test(text);
}

/** A usable copy of a cookies file given by path, or '' if it can't be read. */
export function usableCookiesFile(file: string): string {
  if (!file) return '';
  const known = cookieFiles.get(file);
  if (known !== undefined) return known;
  let copy = '';
  try {
    copy = writePrivate(`cookies_${cookieFiles.size}.txt`, fs.readFileSync(file));
  } catch (err) {
    console.warn(`[cookies] could not read ${file}, continuing without cookies:`, (err as Error).message);
  }
  cookieFiles.set(file, copy);
  return copy;
}

let youtubeCookies: string | undefined;

/** YouTube cookies from YTDLP_COOKIES_B64 (preferred) or YTDLP_COOKIES_FILE; '' when not configured. */
export function youtubeCookiesFile(): string {
  if (youtubeCookies !== undefined) return youtubeCookies;
  youtubeCookies = '';
  if (env.YTDLP_COOKIES_B64) {
    try {
      const text = Buffer.from(env.YTDLP_COOKIES_B64.replace(/\s+/g, ''), 'base64').toString('utf8');
      if (!looksLikeNetscapeCookies(text)) throw new Error('decoded value is not a Netscape cookies.txt');
      youtubeCookies = writePrivate('youtube_cookies.txt', text);
    } catch (err) {
      console.warn('[cookies] YTDLP_COOKIES_B64 is set but unusable, continuing without cookies:', (err as Error).message);
    }
  } else if (env.YTDLP_COOKIES_FILE) {
    youtubeCookies = usableCookiesFile(env.YTDLP_COOKIES_FILE);
  }
  return youtubeCookies;
}

// ---------------------------------------------------------------------------
// yt-dlp command lines
// ---------------------------------------------------------------------------

/** Flags every yt-dlp call gets. Warnings are kept: they go to stderr, which is logged on failure. */
function ytdlpCommonArgs(): string[] {
  const args = ['-m', 'yt_dlp', '--no-cache-dir', '--no-playlist'];
  // YouTube needs a JS runtime to solve its player challenges (EJS); without one most formats go missing.
  if (env.YTDLP_JS_RUNTIME) args.push('--js-runtimes', env.YTDLP_JS_RUNTIME);
  return args;
}

/** YouTube calls: optional cookies and proxy, and the PO Token switch. */
export function youtubeYtdlpArgs(): string[] {
  const args = ytdlpCommonArgs();
  const cookies = youtubeCookiesFile();
  if (cookies) args.push('--cookies', cookies);
  if (env.YTDLP_PROXY) args.push('--proxy', env.YTDLP_PROXY);
  // With the provider plugin installed, yt-dlp fetches PO Tokens when a client needs one ("auto").
  if (!env.YTDLP_POT_ENABLED) {
    args.push('--extractor-args', 'youtube:fetch_pot=never');
  } else if (env.YTDLP_POT_MODE === 'script' && env.BGUTIL_SERVER_DIR) {
    args.push('--extractor-args', `youtubepot-bgutilscript:server_home=${env.BGUTIL_SERVER_DIR}`);
  }
  return args;
}

/** Instagram calls: only Instagram's own cookies, never YouTube's cookies or proxy. */
export function instagramYtdlpArgs(): string[] {
  const args = ytdlpCommonArgs();
  const cookies = usableCookiesFile(env.INSTAGRAM_COOKIES_FILE);
  if (cookies) args.push('--cookies', cookies);
  return args;
}
