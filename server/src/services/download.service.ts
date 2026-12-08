import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { env } from '../config/env';
import { HttpError, NO_AUDIO_MESSAGE } from '../utils/httpError';
import { hasAudioStream } from '../utils/ffmpeg';
import { downloadMedia, DownloadHandle, MediaSource, removeFilesWithPrefix } from './ytdlp.service';
import { getInstagramInfo, instagramSource } from './instagram.service';

export type DownloadStatus = 'queued' | 'downloading' | 'processing' | 'completed' | 'failed' | 'cancelled';

export interface DownloadJob {
  id: string;
  videoId: string;             // Instagram shortcode
  title: string;
  qualityId: string;           // '720p' | ... | 'best' | 'audio'
  status: DownloadStatus;
  phase: string | null;        // human-readable current step
  progress: number;            // 0..100
  speedBps: number | null;
  etaSeconds: number | null;
  fileName: string | null;
  fileSize: number | null;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
  // internal
  media: MediaSource;
  formatSelector: string;
  fallbackSelector: string;
  audioOnly: boolean;
  fileBase: string;
  filePath: string | null;
  handle: DownloadHandle | null;
}

const FILE_PREFIX = 'vm_';
const jobs = new Map<string, DownloadJob>();
const queue: string[] = [];
let active = 0;

function safeFileName(title: string): string {
  return (
    title
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120)
      .replace(/[. ]+$/, '') || 'video'
  );
}

export function publicJob(job: DownloadJob) {
  const { media, formatSelector, fallbackSelector, audioOnly, fileBase, filePath, handle, ...rest } = job;
  return rest;
}

export async function createDownload(input: { videoId: string; qualityId: string }): Promise<DownloadJob> {
  const info = await getInstagramInfo(input.videoId);
  const audioOnly = input.qualityId === 'audio';
  const quality = info.qualities.find((q) => q.id === input.qualityId);
  if (!audioOnly && !quality) throw new HttpError(400, 'That quality is not available for this post.');

  // Instagram serves video-only and audio-only DASH streams plus progressive MP4s (codecs listed as unknown).
  // MP3: the best audio-only stream, else a combined format; never a video quality's id.
  // MP4: the exact chosen video stream + the best audio (heights aren't used: reels are vertical, so
  // "720p" is 720x1280), else a combined format. Every finished file is checked for audio in run().
  const formatSelector = audioOnly
    ? 'bestaudio/best'
    : quality!.muxed
      ? quality!.videoFormatId
      : `${quality!.videoFormatId}+bestaudio/best`;
  const fallbackSelector = audioOnly ? 'bestaudio/best' : 'bestvideo+bestaudio/best';

  const id = uuidv4();
  const job: DownloadJob = {
    id,
    videoId: info.id,
    title: info.title,
    qualityId: audioOnly ? 'audio' : quality!.id,
    status: 'queued',
    phase: 'Waiting in queue',
    progress: 0,
    speedBps: null,
    etaSeconds: null,
    fileName: null,
    fileSize: null,
    error: null,
    createdAt: Date.now(),
    finishedAt: null,
    media: instagramSource(info.id),
    formatSelector,
    fallbackSelector,
    audioOnly,
    fileBase: `${FILE_PREFIX}ig_${info.id}_${id.slice(0, 8)}`,
    filePath: null,
    handle: null,
  };

  jobs.set(id, job);
  queue.push(id);
  pump();
  return job;
}

export function getDownload(id: string): DownloadJob {
  const job = jobs.get(id);
  if (!job) throw new HttpError(404, 'This download has expired. Please start it again.');
  return job;
}

export function cancelDownload(id: string): DownloadJob {
  const job = getDownload(id);
  if (job.status === 'queued') {
    queue.splice(queue.indexOf(id), 1);
  } else if (job.status === 'downloading' || job.status === 'processing') {
    job.handle?.cancel();
  } else {
    return job;
  }
  job.status = 'cancelled';
  job.phase = 'Cancelled';
  job.finishedAt = Date.now();
  return job;
}

function pump() {
  while (active < env.MAX_CONCURRENT_DOWNLOADS && queue.length > 0) {
    const job = jobs.get(queue.shift()!);
    if (!job || job.status !== 'queued') continue;
    active++;
    run(job).finally(() => {
      active--;
      pump();
    });
  }
  // Update queue positions for waiting jobs.
  queue.forEach((id, i) => {
    const job = jobs.get(id);
    if (job) job.phase = i === 0 ? 'Next in queue' : `Waiting in queue (#${i + 1})`;
  });
}

// Status can flip to 'cancelled' while we await, so read it through a function.
const isCancelled = (job: DownloadJob) => job.status === 'cancelled';

async function run(job: DownloadJob) {
  job.status = 'downloading';
  job.phase = 'Starting download';
  const attempt = (selector: string) => {
    job.handle = downloadMedia(job.media, selector, job.audioOnly, job.fileBase, (p) => {
      if (isCancelled(job)) return;
      job.progress = Math.round(p.percent * 10) / 10;
      job.speedBps = p.speedBps;
      job.etaSeconds = p.etaSeconds;
      job.phase =
        p.phase === 'merging' ? 'Merging video and audio' : p.phase === 'converting' ? 'Converting to MP3' : 'Downloading';
      job.status = p.phase === 'downloading' ? 'downloading' : 'processing';
    });
    return job.handle.promise;
  };

  try {
    let filePath: string;
    try {
      filePath = await attempt(job.formatSelector);
    } catch (err: any) {
      // Instagram sometimes refuses one specific stream: let yt-dlp pick an equivalent one.
      if (isCancelled(job) || !['STREAM_REFUSED', 'FORMAT_GONE'].includes(err?.code)) throw err;
      console.warn(`[download] ${job.id}: ${err.code} on "${job.formatSelector}", retrying with "${job.fallbackSelector}"`);
      job.phase = 'Retrying with another stream';
      job.progress = 0;
      filePath = await attempt(job.fallbackSelector);
    }
    if (isCancelled(job)) return;

    // Never hand out a silent file: Instagram sometimes leaves the audio out (e.g. for cloud IPs).
    job.phase = 'Checking audio';
    if ((await hasAudioStream(filePath)) === false) {
      console.warn(`[download] ${job.id}: ${path.basename(filePath)} has no audio stream (selector "${job.formatSelector}")`);
      throw new HttpError(502, NO_AUDIO_MESSAGE, 'IG_NO_AUDIO');
    }

    const quality = job.audioOnly ? '' : ` [${job.qualityId}]`;
    job.filePath = filePath;
    job.fileName = `${safeFileName(job.title)}${quality}${path.extname(filePath)}`;
    job.fileSize = fs.statSync(filePath).size;
    job.status = 'completed';
    job.phase = 'Ready';
    job.progress = 100;
  } catch (err: any) {
    if (isCancelled(job)) return;
    // For MP3, "format not available" means there was no audio-only or combined stream at all.
    if (job.audioOnly && err?.code === 'FORMAT_GONE') err = new HttpError(502, NO_AUDIO_MESSAGE, 'IG_NO_AUDIO');
    job.status = 'failed';
    job.phase = 'Failed';
    job.error = err instanceof HttpError ? err.message : 'The download failed. Please try again.';
    console.error(`[download] ${job.id} failed:`, err.message);
    removeFilesWithPrefix(job.fileBase);
  } finally {
    job.handle = null;
    job.finishedAt = job.finishedAt || Date.now();
    job.speedBps = null;
    job.etaSeconds = null;
  }
}

// ---------------------------------------------------------------------------
// Cleanup — finished jobs and their files expire after DOWNLOAD_FILE_TTL_MINUTES.
// ---------------------------------------------------------------------------

function sweep() {
  const ttl = env.DOWNLOAD_FILE_TTL_MINUTES * 60_000;
  const now = Date.now();
  const liveBases = new Set<string>();

  for (const [id, job] of jobs) {
    if (job.finishedAt && now - job.finishedAt > ttl) {
      removeFilesWithPrefix(job.fileBase);
      jobs.delete(id);
    } else {
      liveBases.add(job.fileBase);
    }
  }

  // Orphans (e.g. left over after a crash): only touch files we created.
  if (!fs.existsSync(env.DOWNLOAD_DIR)) return;
  for (const f of fs.readdirSync(env.DOWNLOAD_DIR)) {
    if (!f.startsWith(FILE_PREFIX)) continue;
    if ([...liveBases].some((b) => f.startsWith(b))) continue;
    const full = path.join(env.DOWNLOAD_DIR, f);
    try {
      if (now - fs.statSync(full).mtimeMs > ttl) fs.unlinkSync(full);
    } catch {
      /* ignore */
    }
  }
}

export function startDownloadSweeper() {
  sweep();
  setInterval(sweep, 5 * 60_000).unref();
}
