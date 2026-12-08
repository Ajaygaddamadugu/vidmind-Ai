import { execFile } from 'child_process';
import fs from 'fs';
import ffmpegPath from 'ffmpeg-static';
import { env, isProduction } from '../config/env';
import { hasInstagramCookies, runPython } from './python.service';

/*
 * Keeps the yt-dlp toolchain healthy at runtime:
 *  - upgrades yt-dlp in the background at startup (Instagram changes too),
 *  - reports versions and memory for the startup log and GET /api/health/ytdlp (no secrets).
 */

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

export interface ToolVersions {
  ytdlp: string | null;
  python: string | null;
  ytdlpLocation: string | null;
}

const VERSION_SCRIPT = `
import json, sys, importlib.metadata as m
def v(name):
    try: return m.version(name)
    except Exception: return None
try:
    import yt_dlp, os
    loc = os.path.dirname(yt_dlp.__file__)
except Exception:
    loc = None
print(json.dumps({"ytdlp": v("yt-dlp"), "python": sys.version.split()[0], "ytdlpLocation": loc}))
`;

let versions: ToolVersions | null = null;

export async function readToolVersions(): Promise<ToolVersions> {
  try {
    const { stdout } = await runPython(['-c', VERSION_SCRIPT], 30_000);
    versions = JSON.parse(stdout);
  } catch (err) {
    console.error('[ytdlp] could not read tool versions:', (err as Error).message.slice(0, 300));
    versions = { ytdlp: null, python: null, ytdlpLocation: null };
  }
  return versions!;
}

let ffmpegVersion: string | null | undefined;
function readFfmpegVersion(): Promise<string | null> {
  if (ffmpegVersion !== undefined) return Promise.resolve(ffmpegVersion);
  return new Promise((resolve) => {
    if (!ffmpegPath) return resolve((ffmpegVersion = null));
    execFile(ffmpegPath, ['-version'], { timeout: 10_000, windowsHide: true }, (err, stdout) => {
      ffmpegVersion = err ? null : stdout.split('\n')[0].replace(/^ffmpeg version\s+/, '').split(' ')[0] || null;
      resolve(ffmpegVersion);
    });
  });
}

// ---------------------------------------------------------------------------
// Self-update (production on Linux only; never blocks startup)
// ---------------------------------------------------------------------------

interface UpdateState {
  state: 'disabled' | 'skipped' | 'pending' | 'running' | 'updated' | 'up-to-date' | 'failed';
  from?: string | null;
  to?: string | null;
  finishedAt?: string;
  error?: string;
}
const update: UpdateState = { state: 'pending' };

const UPDATE_TIMEOUT_MS = 150_000;

export async function autoUpdateYtdlp(): Promise<void> {
  if (!env.YTDLP_AUTO_UPDATE) {
    update.state = 'disabled';
    return;
  }
  if (!isProduction || process.platform !== 'linux') {
    update.state = 'skipped'; // only the production container updates itself
    return;
  }
  update.state = 'running';
  update.from = versions?.ytdlp ?? (await readToolVersions()).ytdlp;
  try {
    // --user installs into ~/.local, which Python puts ahead of the image's copy.
    await runPython(
      ['-m', 'pip', 'install', '--user', '--upgrade', '--no-cache-dir', '--disable-pip-version-check',
       '--break-system-packages', '--quiet', 'yt-dlp[default]'],
      UPDATE_TIMEOUT_MS
    );
    const after = await readToolVersions();
    update.to = after.ytdlp;
    update.state = after.ytdlp && after.ytdlp !== update.from ? 'updated' : 'up-to-date';
    console.log(`[ytdlp] auto-update: ${update.state} (${update.from} -> ${after.ytdlp})`);
  } catch (err: any) {
    update.state = 'failed';
    update.error = err.timedOut ? `timed out after ${UPDATE_TIMEOUT_MS / 1000}s` : String(err.message).split('\n').slice(-3).join(' ').slice(0, 300);
    console.warn(`[ytdlp] auto-update failed, keeping ${update.from}: ${update.error}`);
  } finally {
    update.finishedAt = new Date().toISOString();
  }
}

// ---------------------------------------------------------------------------
// Memory (Linux cgroup files; null elsewhere)
// ---------------------------------------------------------------------------

function readMb(file: string, parse: (s: string) => number | null): number | null {
  try {
    const n = parse(fs.readFileSync(file, 'utf8'));
    return n == null || !Number.isFinite(n) ? null : Math.round(n / 1024 / 1024);
  } catch {
    return null;
  }
}

function memoryReport() {
  return {
    appRssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    containerUsedMb: readMb('/sys/fs/cgroup/memory.current', Number),
    containerLimitMb: readMb('/sys/fs/cgroup/memory.max', (s) => (s.trim() === 'max' ? null : Number(s))),
  };
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export async function ytdlpHealthReport() {
  const [v, ffmpeg] = await Promise.all([versions ?? readToolVersions(), readFfmpegVersion()]);
  return {
    ytdlp: { version: v.ytdlp, python: v.python, location: v.ytdlpLocation },
    autoUpdate: { enabled: env.YTDLP_AUTO_UPDATE, ...update },
    ffmpeg: { available: !!ffmpegPath, version: ffmpeg },
    instagramCookies: hasInstagramCookies(), // yes/no only, never the value
    memory: memoryReport(),
  };
}

/** One startup log line, so the deploy logs show exactly what's running. */
export async function logToolVersions(prefix = 'startup'): Promise<void> {
  const v = await readToolVersions();
  const ffmpeg = await readFfmpegVersion();
  console.log(
    `[ytdlp] ${prefix}: yt-dlp ${v.ytdlp ?? 'MISSING'}, ffmpeg ${ffmpeg ?? 'MISSING'}, ` +
      `Instagram cookies ${hasInstagramCookies() ? 'yes' : 'no'}`
  );
}
