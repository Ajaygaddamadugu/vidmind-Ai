import { ChildProcess, execFile, spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import ffmpegPath from 'ffmpeg-static';
import { env, isProduction } from '../config/env';
import { runPython, youtubeCookiesFile, youtubeSlotStats } from './python.service';

/*
 * Keeps the YouTube toolchain healthy at runtime:
 *  - starts the bgutil PO Token provider (HTTP server on 127.0.0.1) next to Express,
 *  - upgrades yt-dlp (+ its matching yt-dlp-ejs) in the background at startup,
 *  - reports versions and memory for the startup log and GET /api/health/ytdlp (no secrets).
 */

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

export interface ToolVersions {
  ytdlp: string | null;
  ytdlpEjs: string | null;
  potPlugin: string | null;
  transcriptApi: string | null;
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
print(json.dumps({"ytdlp": v("yt-dlp"), "ytdlpEjs": v("yt-dlp-ejs"), "potPlugin": v("bgutil-ytdlp-pot-provider"),
                  "transcriptApi": v("youtube-transcript-api"), "python": sys.version.split()[0], "ytdlpLocation": loc}))
`;

let versions: ToolVersions | null = null;

export async function readToolVersions(): Promise<ToolVersions> {
  try {
    const { stdout } = await runPython(['-c', VERSION_SCRIPT], 30_000);
    versions = JSON.parse(stdout);
  } catch (err) {
    console.error('[ytdlp] could not read tool versions:', (err as Error).message.slice(0, 300));
    versions = { ytdlp: null, ytdlpEjs: null, potPlugin: null, transcriptApi: null, python: null, ytdlpLocation: null };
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
    // --user installs into ~/.local, which Python puts ahead of the image's copy. The [default]
    // extra upgrades yt-dlp-ejs to the version that release pins, so the two always match.
    await runPython(
      ['-m', 'pip', 'install', '--user', '--upgrade', '--no-cache-dir', '--disable-pip-version-check',
       '--break-system-packages', '--quiet', 'yt-dlp[default]'],
      UPDATE_TIMEOUT_MS
    );
    const after = await readToolVersions();
    update.to = after.ytdlp;
    update.state = after.ytdlp && after.ytdlp !== update.from ? 'updated' : 'up-to-date';
    console.log(`[ytdlp] auto-update: ${update.state} (${update.from} -> ${after.ytdlp}, ejs ${after.ytdlpEjs})`);
  } catch (err: any) {
    update.state = 'failed';
    update.error = err.timedOut ? `timed out after ${UPDATE_TIMEOUT_MS / 1000}s` : String(err.message).split('\n').slice(-3).join(' ').slice(0, 300);
    console.warn(`[ytdlp] auto-update failed, keeping ${update.from}: ${update.error}`);
  } finally {
    update.finishedAt = new Date().toISOString();
  }
}

// ---------------------------------------------------------------------------
// PO Token provider (bgutil-ytdlp-pot-provider HTTP server)
// ---------------------------------------------------------------------------

interface PotState {
  child: ChildProcess | null;
  restarts: number;
  lastExit: string | null;
  stopping: boolean;
}
const pot: PotState = { child: null, restarts: 0, lastExit: null, stopping: false };

/** The provider entry point for the current mode, or null if it isn't installed here. */
function potProviderFile(mode = env.YTDLP_POT_MODE): string | null {
  if (!env.BGUTIL_SERVER_DIR) return null;
  const file = path.join(env.BGUTIL_SERVER_DIR, 'build', mode === 'http' ? 'main.js' : 'generate_once.js');
  return fs.existsSync(file) ? file : null;
}

export function startPotProvider(): void {
  if (!env.YTDLP_POT_ENABLED) {
    console.log('[pot] PO Token provider disabled (YTDLP_POT_ENABLED=false)');
    return;
  }
  const script = potProviderFile();
  if (!script) {
    console.log('[pot] bgutil provider not installed here (BGUTIL_SERVER_DIR unset or missing); yt-dlp runs without PO Tokens');
    return;
  }
  if (env.YTDLP_POT_MODE === 'script') {
    console.log(`[pot] PO Token provider in script mode (started by yt-dlp when a token is needed): ${script}`);
    return;
  }

  const launch = () => {
    if (pot.stopping) return;
    // Same Node binary as Express. Localhost-only (the server's default); a heap cap keeps it predictable on 512 MB.
    const child = spawn(process.execPath, ['--max-old-space-size=160', script, '--port', String(env.BGUTIL_PORT)], {
      cwd: env.BGUTIL_SERVER_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    pot.child = child;
    child.stdout?.on('data', () => {}); // drained; the provider is chatty and logs nothing we need
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-2000);
    });
    child.on('exit', (code, signal) => {
      pot.child = null;
      if (pot.stopping) return;
      pot.lastExit = `code ${code ?? '-'} signal ${signal ?? '-'} at ${new Date().toISOString()}`;
      pot.restarts++;
      const delay = Math.min(60_000, 2_000 * 2 ** Math.min(pot.restarts, 5));
      console.warn(`[pot] provider exited (${pot.lastExit}); restarting in ${delay / 1000}s.`, stderr.slice(-500));
      setTimeout(launch, delay).unref();
    });
  };
  launch();
  console.log(`[pot] starting bgutil PO Token provider on 127.0.0.1:${env.BGUTIL_PORT}`);

  const stop = () => {
    pot.stopping = true;
    pot.child?.kill();
  };
  process.once('exit', stop);
  for (const sig of ['SIGTERM', 'SIGINT'] as const) {
    process.once(sig, () => {
      stop();
      process.exit(0);
    });
  }
}

async function pingPotProvider(): Promise<{ version?: string; uptimeSeconds?: number } | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${env.BGUTIL_PORT}/ping`, { signal: AbortSignal.timeout(2_000) });
    if (!res.ok) return null;
    const body: any = await res.json();
    return { version: body.version, uptimeSeconds: Math.round(body.server_uptime ?? 0) };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Memory (Linux /proc and cgroup files; null elsewhere)
// ---------------------------------------------------------------------------

function readMb(file: string, parse: (s: string) => number | null): number | null {
  try {
    const n = parse(fs.readFileSync(file, 'utf8'));
    return n == null || !Number.isFinite(n) ? null : Math.round(n / 1024 / 1024);
  } catch {
    return null;
  }
}
const rssOf = (pid?: number) =>
  pid ? readMb(`/proc/${pid}/status`, (s) => Number(s.match(/VmRSS:\s+(\d+)/)?.[1]) * 1024 || null) : null;

function memoryReport() {
  return {
    appRssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    potProviderRssMb: rssOf(pot.child?.pid),
    containerUsedMb: readMb('/sys/fs/cgroup/memory.current', Number),
    containerLimitMb: readMb('/sys/fs/cgroup/memory.max', (s) => (s.trim() === 'max' ? null : Number(s))),
  };
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export async function ytdlpHealthReport() {
  const http = env.YTDLP_POT_MODE === 'http';
  const [v, ffmpeg, ping] = await Promise.all([
    versions ?? readToolVersions(),
    readFfmpegVersion(),
    http ? pingPotProvider() : Promise.resolve(null),
  ]);
  return {
    ytdlp: { version: v.ytdlp, ejs: v.ytdlpEjs, python: v.python, location: v.ytdlpLocation },
    autoUpdate: { enabled: env.YTDLP_AUTO_UPDATE, ...update },
    jsRuntime: env.YTDLP_JS_RUNTIME ? { name: env.YTDLP_JS_RUNTIME, version: process.version } : null,
    poToken: {
      enabled: env.YTDLP_POT_ENABLED,
      plugin: v.potPlugin,
      mode: env.YTDLP_POT_MODE,
      provider: {
        installed: !!potProviderFile(),
        // Only the http mode has a resident server to check; script mode runs per token.
        ...(http
          ? { reachable: !!ping, version: ping?.version ?? null, uptimeSeconds: ping?.uptimeSeconds ?? null, restarts: pot.restarts, lastExit: pot.lastExit }
          : {}),
      },
    },
    ffmpeg: { available: !!ffmpegPath, version: ffmpeg },
    transcriptApi: v.transcriptApi,
    fallbacks: { cookies: !!youtubeCookiesFile(), proxy: !!env.YTDLP_PROXY }, // booleans only, never values
    limits: { jsHeapCapMb: env.YTDLP_JS_HEAP_MB || null, youtubeProcesses: youtubeSlotStats() },
    memory: memoryReport(),
  };
}

/** One startup log line per tool, so the deploy logs show exactly what's running. */
export async function logToolVersions(prefix = 'startup'): Promise<void> {
  const v = await readToolVersions();
  const ffmpeg = await readFfmpegVersion();
  console.log(
    `[ytdlp] ${prefix}: yt-dlp ${v.ytdlp ?? 'MISSING'}, yt-dlp-ejs ${v.ytdlpEjs ?? 'MISSING'}, ` +
      `JS runtime ${env.YTDLP_JS_RUNTIME || 'yt-dlp default'} (node ${process.version}), ` +
      `PO Token plugin ${v.potPlugin ?? 'not installed'} (${env.YTDLP_POT_ENABLED ? `enabled, ${env.YTDLP_POT_MODE} mode, provider ${potProviderFile() ? 'installed' : 'MISSING'}` : 'disabled'}), ` +
      `ffmpeg ${ffmpeg ?? 'MISSING'}, cookies ${youtubeCookiesFile() ? 'yes' : 'no'}, proxy ${env.YTDLP_PROXY ? 'yes' : 'no'}`
  );
}
