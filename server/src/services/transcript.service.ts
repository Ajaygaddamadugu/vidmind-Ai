import fs from 'fs';
import os from 'os';
import path from 'path';
import ffmpegPath from 'ffmpeg-static';
import { runPython, runYoutubeYtdlp, youtubeCookiesFile, youtubeYtdlpArgs } from './python.service';
import { env } from '../config/env';
import { canonicalUrl } from '../utils/youtube';
import { translateSegmentsToEnglish } from './translation.service';
import { HttpError } from '../utils/httpError';

export interface TranscriptSegment {
  text: string;
  start: number;
  duration: number;
}

export interface TranscriptResult {
  segments: TranscriptSegment[];   // English when possible — used by summary, chat and subtitles
  language: string;                // display name of `segments` language
  languageCode: string;
  translatedBy: 'youtube' | 'ai' | null;
  isGenerated: boolean;            // auto-generated captions (less accurate)
  original: { language: string; languageCode: string; segments: TranscriptSegment[] } | null;
  translationFailed?: boolean;     // AI translation was attempted and failed — retry later
}

/**
 * Fetches captions through the Python helper. Returns null when the video has no captions.
 */
export async function fetchTranscript(
  videoId: string,
  onTranslateProgress?: (fraction: number) => void
): Promise<TranscriptResult | null> {
  const scriptPath = path.resolve(__dirname, '../utils/get_transcript.py');
  let raw: any;
  try {
    const { stdout } = await runPython([scriptPath, videoId], 120_000, 50, {
      VIDMIND_COOKIES: youtubeCookiesFile(),
      VIDMIND_PROXY: env.YTDLP_PROXY,
    });
    raw = JSON.parse(stdout);
  } catch (err: any) {
    console.error('[transcript] helper failed:', String(err.stderr || err.message).slice(-1500));
    raw = { success: false, error: 'helper failed' };
  }

  // The caption API can't use PO Tokens, so it is often blocked on cloud IPs. Fall back to yt-dlp,
  // which gets the same PO Token / cookies / proxy treatment as metadata and downloads.
  if (!raw.success && !/no captions|unavailable/i.test(raw.error || '')) {
    console.warn(`[transcript] caption API failed for ${videoId} (${raw.error}); trying yt-dlp subtitles`);
    raw = await fetchSubtitlesViaYtdlp(videoId).catch((err) => {
      console.error('[transcript] yt-dlp subtitles failed:', String(err.stderr || err.message).slice(-1500));
      return { success: false, error: 'Could not load captions for this video. Please try again.' };
    });
  }

  if (!raw.success) {
    if (/no captions|unavailable/i.test(raw.error || '')) return null;
    throw new HttpError(502, raw.error || 'Could not load captions for this video.');
  }

  const result: TranscriptResult = {
    segments: raw.transcript,
    language: raw.language,
    languageCode: raw.languageCode,
    translatedBy: raw.translated ? 'youtube' : null,
    isGenerated: !!raw.isGenerated,
    original: raw.original
      ? { language: raw.original.language, languageCode: raw.original.languageCode, segments: raw.original.transcript }
      : null,
  };

  // YouTube could not translate — do it ourselves with the LLM.
  if (!String(result.languageCode).toLowerCase().startsWith('en') && result.segments.length > 0) {
    const sourceName = String(result.language).replace(/\s*\(auto-generated\)/i, '');
    const original = { language: result.language, languageCode: result.languageCode, segments: result.segments };
    try {
      const english = await translateSegmentsToEnglish(result.segments, sourceName, onTranslateProgress);
      return { ...result, segments: english, language: 'English', languageCode: 'en', translatedBy: 'ai', original };
    } catch (err) {
      console.warn('[transcript] AI translation failed, keeping original language:', (err as Error).message);
      return { ...result, translationFailed: true };
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Fallback: captions through yt-dlp (same output shape as get_transcript.py)
// ---------------------------------------------------------------------------

function json3ToSegments(file: string): TranscriptSegment[] {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const segments: TranscriptSegment[] = [];
  for (const ev of data.events || []) {
    if (!ev.segs) continue;
    const text = ev.segs.map((s: any) => s.utf8 || '').join('').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    segments.push({ text, start: (ev.tStartMs || 0) / 1000, duration: (ev.dDurationMs || 0) / 1000 });
  }
  return segments;
}

/**
 * Downloads English captions (human-made preferred, else auto-generated or YouTube's auto-translation)
 * plus the original-language auto captions, in one yt-dlp call.
 */
export async function fetchSubtitlesViaYtdlp(videoId: string): Promise<any> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vidmind-subs-'));
  try {
    // --ignore-errors: if one track fails (e.g. HTTP 429 on YouTube's auto-translation), keep the others;
    // an original-language track alone still works, since the caller translates it with the AI.
    await runYoutubeYtdlp(
      [
        ...youtubeYtdlpArgs(),
        '--ignore-errors',
        '--skip-download', '--write-info-json', '--write-subs', '--write-auto-subs', '--sleep-subtitles', '1',
        // Exact tracks only: English (manual or auto), regional English, and the spoken-language original
        // (*-orig). yt-dlp matches case-insensitively, so "en-.."-style patterns would also pull machine
        // translations like "en-de" (English from German) and trigger HTTP 429. ("en-ca" is Catalan, so skipped.)
        '--sub-format', 'json3', '--sub-langs', 'en,en-US,en-GB,en-IN,en-AU,.*-orig',
        ...(ffmpegPath ? ['--ffmpeg-location', ffmpegPath] : []),
        '-o', path.join(dir, 'v.%(ext)s'),
        '--', canonicalUrl(videoId),
      ],
      150_000
    ).catch((err) => {
      // yt-dlp exits non-zero when any track failed; carry on if the metadata was written.
      if (!fs.existsSync(path.join(dir, 'v.info.json'))) throw err;
      const errors = String(err.stderr || err.message).split(/\r?\n/).filter((l) => l.includes('ERROR'));
      console.warn('[transcript] some subtitle tracks failed:', errors.join(' ').slice(0, 300));
    });

    const info = JSON.parse(fs.readFileSync(path.join(dir, 'v.info.json'), 'utf8'));
    const manual: Record<string, any[]> = info.subtitles || {};
    const auto: Record<string, any[]> = info.automatic_captions || {};
    const files = new Map<string, string>(); // lang -> json3 path
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(/^v\.(.+)\.json3$/);
      if (m) files.set(m[1], path.join(dir, f));
    }
    if (files.size === 0) return { success: false, error: 'This video has no captions.' };

    const isManual = (lang: string) => !!manual[lang];
    const nameOf = (lang: string) => {
      const name = String((manual[lang] || auto[lang] || [])[0]?.name || lang).replace(/\s*\(original\)/i, '');
      return isManual(lang) ? name : `${name} (auto-generated)`;
    };
    const code = (lang: string) => lang.replace(/-orig$/, '');
    const langs = [...files.keys()];

    const originalLang = langs.find((l) => l.endsWith('-orig') && !l.startsWith('en'));
    const englishLang =
      langs.find((l) => l.startsWith('en') && !l.endsWith('-orig') && isManual(l)) ||
      langs.find((l) => l === 'en-orig') ||
      langs.find((l) => l.startsWith('en') && !l.endsWith('-orig'));

    const original = originalLang
      ? { language: nameOf(originalLang), languageCode: code(originalLang), transcript: json3ToSegments(files.get(originalLang)!) }
      : null;

    if (englishLang) {
      const transcript = json3ToSegments(files.get(englishLang)!);
      // Auto "en" on a video whose spoken language isn't English is YouTube's machine translation.
      const translated = !!original && !isManual(englishLang) && englishLang !== 'en-orig';
      if (transcript.length > 0) {
        return {
          success: true,
          transcript,
          language: translated ? 'English' : nameOf(englishLang),
          languageCode: 'en',
          translated,
          isGenerated: !isManual(englishLang),
          original: translated ? original : null,
        };
      }
    }
    if (original && original.transcript.length > 0) {
      return { success: true, ...original, translated: false, isGenerated: true, original: null };
    }
    return { success: false, error: 'This video has no captions.' };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
