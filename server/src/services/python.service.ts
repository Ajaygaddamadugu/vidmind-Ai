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
export function runPython(args: string[], timeoutMs = 120_000, maxBufferMb = 50): Promise<PythonResult> {
  return new Promise((resolve, reject) => {
    execFile(
      env.PYTHON_BIN,
      args,
      { maxBuffer: maxBufferMb * 1024 * 1024, timeout: timeoutMs, windowsHide: true },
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

// yt-dlp writes cookies back to the file when it exits, and secret mounts (e.g. Render's /etc/secrets)
// are read-only, so yt-dlp always gets a private, owner-only copy. Contents are never logged.
let cookiesCopy: string | undefined;

const looksLikeNetscapeCookies = (text: string) =>
  /^# (Netscape )?HTTP Cookie File/m.test(text) || /^[^#\s][^\t\n]*\t(TRUE|FALSE)\t/m.test(text);

/** Instagram cookies from INSTAGRAM_COOKIES_B64 (preferred) or INSTAGRAM_COOKIES_FILE; '' when not set. */
function instagramCookiesFile(): string {
  if (cookiesCopy !== undefined) return cookiesCopy;
  cookiesCopy = '';
  let contents: string | Buffer | null = null;
  try {
    if (env.INSTAGRAM_COOKIES_B64) {
      const text = Buffer.from(env.INSTAGRAM_COOKIES_B64.replace(/\s+/g, ''), 'base64').toString('utf8');
      if (!looksLikeNetscapeCookies(text)) throw new Error('INSTAGRAM_COOKIES_B64 is not a base64 Netscape cookies.txt');
      contents = text;
    } else if (env.INSTAGRAM_COOKIES_FILE) {
      contents = fs.readFileSync(env.INSTAGRAM_COOKIES_FILE);
    }
    if (contents) {
      const file = path.join(os.tmpdir(), `vidmind_${process.pid}_instagram_cookies.txt`);
      fs.writeFileSync(file, contents, { mode: 0o600 });
      fs.chmodSync(file, 0o600); // mode is ignored if the file already existed
      cookiesCopy = file;
    }
  } catch (err) {
    // Message only; the cookie contents are never logged.
    console.warn('[cookies] Instagram cookies are set but unusable, continuing without them:', (err as Error).message);
  }
  return cookiesCopy;
}

export const hasInstagramCookies = () => !!instagramCookiesFile();

/** Flags every yt-dlp call gets. Warnings are kept: they go to stderr, which is logged on failure. */
export function instagramYtdlpArgs(): string[] {
  const args = ['-m', 'yt_dlp', '--no-cache-dir', '--no-playlist'];
  const cookies = instagramCookiesFile();
  if (cookies) args.push('--cookies', cookies);
  return args;
}
