import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import fs from 'fs';
import { ytdlpFfmpegLocation } from '../utils/ffmpeg';
import { env } from '../config/env';
import { HttpError } from '../utils/httpError';

export interface VideoQuality {
  id: string;            // '1080p', '720p', ...
  height: number;
  label: string;         // '1080p'
  videoFormatId: string; // yt-dlp video-only (or muxed) format id
  muxed: boolean;        // format already contains audio
  videoSizeBytes: number | null;
}

export interface AudioTrack {
  id: string;            // yt-dlp audio format id
  language: string | null;
  label: string;         // 'Default'
  isOriginal: boolean;
  sizeBytes: number | null;
}

export interface VideoMetadata {
  id: string;
  title: string;
  channel: string;
  duration: number;
  thumbnail: string;
  url: string;
  qualities: VideoQuality[];
  audioTracks: AudioTrack[];
}

// ---------------------------------------------------------------------------
// Downloading
// ---------------------------------------------------------------------------

export interface DownloadProgress {
  percent: number;        // 0-100 overall
  speedBps: number | null;
  etaSeconds: number | null;
  phase: 'downloading' | 'merging' | 'converting';
}

export interface DownloadHandle {
  promise: Promise<string>;
  cancel: () => void;
}

const PROGRESS_PREFIX = 'VMPROG';
const SUBTITLE_EXT = /\.(vtt|srt|ttml|srv\d|json3)$/i;

/** Where a download comes from. The URL is always one we built, never raw user input. */
export interface MediaSource {
  url: string;
  ytdlpArgs: () => string[]; // base yt-dlp flags (e.g. cookies)
  toError: (stderr: string) => HttpError;
}

/**
 * Runs yt-dlp to download `formatSelector` into DOWNLOAD_DIR/<fileBase>.<ext>.
 * Reports overall progress across the video + audio streams and the merge step.
 */
export function downloadMedia(
  source: MediaSource,
  formatSelector: string,
  audioOnly: boolean,
  fileBase: string,
  onProgress: (p: DownloadProgress) => void
): DownloadHandle {
  fs.mkdirSync(env.DOWNLOAD_DIR, { recursive: true });

  const args = [...source.ytdlpArgs(), '--newline', '--no-part', '--no-mtime'];
  if (ytdlpFfmpegLocation) args.push('--ffmpeg-location', ytdlpFfmpegLocation);
  args.push('-f', formatSelector);
  if (audioOnly) {
    args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0');
  } else {
    args.push('--merge-output-format', 'mp4');
  }
  args.push(
    '--progress-template',
    `download:${PROGRESS_PREFIX} %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s |%(progress.filename)s`,
    '-o',
    path.join(env.DOWNLOAD_DIR, `${fileBase}.%(ext)s`),
    '--',
    source.url
  );

  // The exact command, so the server logs show what ran (the cookies path is a temp file, never its contents).
  console.log(`[yt-dlp] download: python ${args.join(' ')}`);

  const streamCount = audioOnly || !formatSelector.includes('+') ? 1 : 2;
  let child: ChildProcess | null = null;
  let cancelled = false;

  const promise = new Promise<string>((resolve, reject) => {
    child = spawn(env.PYTHON_BIN, args, { windowsHide: true });

    let stderr = '';
    let streamIndex = -1;
    let lastFile = '';
    let lastPercent = 0;

    const report = (p: DownloadProgress) => {
      // Never move backwards — keeps the progress bar calm.
      p.percent = Math.max(lastPercent, Math.min(99.5, p.percent));
      lastPercent = p.percent;
      onProgress(p);
    };

    let buffer = '';
    child.stdout!.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (line.startsWith(PROGRESS_PREFIX)) {
          const [nums, filename = ''] = line.slice(PROGRESS_PREFIX.length + 1).split('|');
          if (SUBTITLE_EXT.test(filename)) continue;
          if (filename !== lastFile) {
            lastFile = filename;
            streamIndex = Math.min(streamIndex + 1, streamCount - 1);
          }
          const [done, total, estimate, speed, eta] = nums.trim().split(' ').map((n) => (n === 'NA' ? NaN : Number(n)));
          const size = Number.isFinite(total) ? total : estimate;
          const fraction = Number.isFinite(size) && size > 0 ? Math.min(1, done / size) : 0;
          // First stream (video) is ~85% of the work when there are two.
          const weights = streamCount === 2 ? [0.85, 0.12] : [0.97];
          const base = weights.slice(0, Math.max(0, streamIndex)).reduce((a, b) => a + b, 0);
          report({
            percent: (base + weights[Math.max(0, streamIndex)] * fraction) * 100,
            speedBps: Number.isFinite(speed) ? speed : null,
            etaSeconds: Number.isFinite(eta) ? eta : null,
            phase: 'downloading',
          });
        } else if (line.includes('[Merger]')) {
          report({ percent: 98, speedBps: null, etaSeconds: null, phase: 'merging' });
        } else if (line.includes('[ExtractAudio]')) {
          report({ percent: 98, speedBps: null, etaSeconds: null, phase: 'converting' });
        }
      }
    });

    child.stderr!.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 20_000) stderr = stderr.slice(-20_000);
    });

    child.on('error', (err) => reject(source.toError(err.message)));

    child.on('close', (code) => {
      if (cancelled) return reject(new HttpError(499, 'Download cancelled', 'CANCELLED'));
      if (code !== 0) {
        console.error(`[yt-dlp] download failed (${code}):`, stderr.slice(-2000));
        removeFilesWithPrefix(fileBase);
        return reject(source.toError(stderr));
      }
      const wantedExt = audioOnly ? '.mp3' : '.mp4';
      const files = fs.readdirSync(env.DOWNLOAD_DIR).filter((f) => f.startsWith(fileBase));
      const finalFile = files.find((f) => f.endsWith(wantedExt)) || files.find((f) => !SUBTITLE_EXT.test(f));
      if (!finalFile) return reject(new HttpError(500, 'Download finished but the file was not found.'));
      resolve(path.join(env.DOWNLOAD_DIR, finalFile));
    });
  });

  return {
    promise,
    cancel: () => {
      cancelled = true;
      child?.kill();
      // Give Windows a moment to release file handles before cleanup.
      setTimeout(() => removeFilesWithPrefix(fileBase), 1500);
    },
  };
}

export function removeFilesWithPrefix(prefix: string) {
  if (!fs.existsSync(env.DOWNLOAD_DIR)) return;
  for (const f of fs.readdirSync(env.DOWNLOAD_DIR)) {
    if (f.startsWith(prefix)) {
      try {
        fs.unlinkSync(path.join(env.DOWNLOAD_DIR, f));
      } catch {
        /* file still locked — the periodic sweep will get it */
      }
    }
  }
}
