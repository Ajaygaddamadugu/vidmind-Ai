export class HttpError extends Error {
  constructor(public statusCode: number, message: string, public code?: string) {
    super(message);
    this.name = 'HttpError';
  }
}

/**
 * Turns noisy yt-dlp / Python stderr from an Instagram request into a message a user can act on.
 * Callers log the original stderr (truncated) so the server logs keep the real cause.
 */
export function friendlyInstagramError(raw: string): HttpError {
  const text = raw.toLowerCase().replace(/[‘’]/g, "'");
  if (
    text.includes('empty media response') ||
    text.includes('login required') ||
    text.includes('requested content is not available') ||
    text.includes('use --cookies')
  ) {
    return new HttpError(
      403,
      "Instagram didn't share this post with us. It may be private, removed, or Instagram is limiting downloads right now. Please try again later.",
      'IG_LOGIN'
    );
  }
  if (text.includes('no video formats') || text.includes('there is no video in this post')) {
    return new HttpError(400, 'This post has no video. Only reels and video posts can be downloaded.', 'IG_NO_VIDEO');
  }
  // ffmpeg / ffprobe failed after the download (MP3 conversion or merging): not Instagram's fault.
  if (/postprocessing:|unable to obtain file audio codec|ffprobe (and ffmpeg )?not found|conversion failed/.test(text)) {
    return /audio codec|extractaudio|mp3/.test(text)
      ? new HttpError(500, "Couldn't convert this reel to MP3. Please try again.", 'CONVERT_FAILED')
      : new HttpError(500, "Couldn't process this video after downloading it. Please try again.", 'CONVERT_FAILED');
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
