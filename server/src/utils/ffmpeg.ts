import { execFile } from 'child_process';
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

/**
 * Whether a media file contains at least one audio stream. Uses ffprobe when available,
 * otherwise reads `ffmpeg -i` output. Resolves null if neither tool could tell.
 */
export function hasAudioStream(file: string): Promise<boolean | null> {
  return new Promise((resolve) => {
    if (ffprobeBin) {
      execFile(
        ffprobeBin,
        ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file],
        { timeout: 30_000, windowsHide: true },
        (err, stdout) => resolve(err ? null : stdout.trim().length > 0)
      );
    } else if (ffmpegBin) {
      // `ffmpeg -i` with no output exits non-zero but still lists the streams on stderr.
      execFile(ffmpegBin, ['-hide_banner', '-i', file], { timeout: 30_000, windowsHide: true }, (_err, _out, stderr) =>
        resolve(/Stream #\S+.*: Audio:/.test(stderr) ? true : /Stream #/.test(stderr) ? false : null)
      );
    } else {
      resolve(null);
    }
  });
}
