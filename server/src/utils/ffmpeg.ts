import fs from 'fs';
import path from 'path';
import ffmpegStatic from 'ffmpeg-static';
import { env } from '../config/env';

/*
 * Where ffmpeg and ffprobe live.
 *  - FFMPEG_DIR (set in the Docker image to Debian's /usr/bin): a folder with both binaries.
 *    yt-dlp needs ffprobe to read the audio codec when converting to MP3.
 *  - Otherwise the ffmpeg-static npm binary (ffmpeg only; fine for local development).
 */

const exe = process.platform === 'win32' ? '.exe' : '';
const inDir = (name: string) => {
  if (!env.FFMPEG_DIR) return null;
  const file = path.join(env.FFMPEG_DIR, name + exe);
  return fs.existsSync(file) ? file : null;
};

export const ffmpegBin: string | null = inDir('ffmpeg') ?? (ffmpegStatic || null);
export const ffprobeBin: string | null = inDir('ffprobe');

/** What to pass to yt-dlp's --ffmpeg-location: the folder (so it finds ffprobe too), else the ffmpeg file. */
export const ytdlpFfmpegLocation: string | null = inDir('ffmpeg') ? env.FFMPEG_DIR : ffmpegBin;
