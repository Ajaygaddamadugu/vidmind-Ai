export class HttpError extends Error {
  constructor(public statusCode: number, message: string, public code?: string) {
    super(message);
    this.name = 'HttpError';
  }
}

export const NO_AUDIO_MESSAGE =
  "Instagram didn't send this reel's audio to our server, so it can't be saved with sound. Please try again later or try another reel.";

/**
 * Turns noisy yt-dlp / Python stderr from an Instagram request into a message a user can act on.
 * Callers log the original stderr (truncated) so the server logs keep the real cause.
 */
export function friendlyInstagramError(raw: string): HttpError {
  const all = raw.toLowerCase().replace(/[‘’]/g, "'");
  // Match on yt-dlp's ERROR lines only: warnings such as "Instagram API is not granting access" also
  // appear in runs that fail for unrelated reasons (or succeed).
  const errorLines = all.split(/\r?\n/).filter((l) => l.includes('error'));
  const text = errorLines.length ? errorLines.join('\n') : all;
  // ffprobe found no audio in the downloaded file: Instagram didn't include the audio stream.
  if (text.includes('unable to obtain file audio codec')) {
    return new HttpError(502, NO_AUDIO_MESSAGE, 'IG_NO_AUDIO');
  }
  // ffmpeg failed after the download (MP3 conversion or merging): not Instagram's fault.
  if (/postprocessing:|ffprobe (and ffmpeg )?not found|conversion failed/.test(text)) {
    return /extractaudio|mp3/.test(text)
      ? new HttpError(500, "Couldn't convert this reel to MP3. Please try again.", 'CONVERT_FAILED')
      : new HttpError(500, "Couldn't process this video after downloading it. Please try again.", 'CONVERT_FAILED');
  }
  // Login-only post, or Instagram withholding the post from this server's IP.
  if (
    text.includes('not granting access') ||
    text.includes('empty media response') ||
    text.includes('login required') ||
    text.includes('requested content is not available') ||
    text.includes('use --cookies')
  ) {
    return new HttpError(
      403,
      "Instagram didn't allow access to this reel. It may be private or restricted. Try another public reel.",
      'IG_LOGIN'
    );
  }
  if (text.includes('no video formats') || text.includes('there is no video in this post')) {
    return new HttpError(400, 'This post has no video. Only reels and video posts can be downloaded.', 'IG_NO_VIDEO');
  }
  if (/rate-?limit|http error 429|too many requests/.test(text)) {
    return new HttpError(503, 'Instagram is temporarily limiting requests from this server. Please try again in a few minutes.', 'IG_RATE_LIMITED');
  }
  if (text.includes('private')) {
    return new HttpError(400, 'This post is private, so it cannot be downloaded.', 'PRIVATE');
  }
  // A refused or vanished stream URL (403/404 while downloading): the download retries with an equivalent stream.
  if (text.includes('http error 403') || text.includes('forbidden') || /unable to download video data: http error 404/.test(text)) {
    return new HttpError(502, 'Instagram refused to send this video. Please try again or pick a different quality.', 'STREAM_REFUSED');
  }
  if (text.includes('requested format is not available')) {
    return new HttpError(400, 'That quality is no longer available for this post. Please pick another one.', 'FORMAT_GONE');
  }
  if (/not available|no longer available|been removed|does not exist|page not found|http error 404/.test(text)) {
    return new HttpError(404, 'This post is unavailable. It may have been removed or made private.', 'UNAVAILABLE');
  }
  if (text.includes('enoent') || text.includes('no module named')) {
    return new HttpError(500, 'Server is missing yt-dlp. Install it with: pip install -r server/requirements.txt', 'SETUP');
  }
  return new HttpError(502, 'Could not reach Instagram for this post. Please try again.', 'IG_ERROR');
}
