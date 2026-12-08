export class HttpError extends Error {
  constructor(public statusCode: number, message: string, public code?: string) {
    super(message);
    this.name = 'HttpError';
  }
}

/** Instagram-specific failures first, then the shared yt-dlp messages. */
export function friendlyInstagramError(raw: string): HttpError {
  const text = raw.toLowerCase();
  if (
    text.includes('empty media response') ||
    text.includes('login required') ||
    text.includes('requested content is not available') ||
    text.includes('rate-limit') ||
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
  return friendlyYoutubeError(raw, 'Instagram');
}

/**
 * Turns noisy yt-dlp / Python stderr into a message a user can act on.
 * Callers log the original stderr (truncated) so the server logs keep the real cause.
 * Order matters: e.g. the age gate also says "Sign in to confirm…", so it is checked before the bot check.
 */
export function friendlyYoutubeError(raw: string, platform = 'YouTube'): HttpError {
  const text = raw.toLowerCase().replace(/[‘’]/g, "'"); // YouTube uses curly apostrophes
  if (text.includes('private video')) {
    return new HttpError(400, 'This video is private, so it cannot be processed.', 'PRIVATE');
  }
  if (/confirm your age|age[- ]restricted|inappropriate for some users/.test(text)) {
    return new HttpError(400, 'This video is age-restricted, so it cannot be processed.', 'AGE_RESTRICTED');
  }
  if (/not available in your country|not made this video available in your country|blocked it in your country|geo[- ]?restrict/.test(text)) {
    return new HttpError(451, `This video isn't available in the region where our server runs.`, 'REGION_BLOCKED');
  }
  if (
    /sign in to confirm you're not a bot|not a bot|http error 429|too many requests|failed to extract any player response|this content isn't available, try again later/.test(
      text
    )
  ) {
    return new HttpError(503, `${platform} is temporarily blocking requests from this server. Please try again in a few minutes.`, 'YT_BLOCKED');
  }
  if (text.includes('no video formats found')) {
    // Usually a failed JS challenge or missing PO Token after a YouTube change, not a problem with the video.
    return new HttpError(502, `${platform} didn't return any downloadable formats for this video right now. Please try again in a little while.`, 'YT_NO_FORMATS');
  }
  if (text.includes('members-only') || text.includes('join this channel')) {
    return new HttpError(400, 'This video is for channel members only.', 'MEMBERS_ONLY');
  }
  if (text.includes('premiere') || text.includes('live event will begin')) {
    return new HttpError(400, 'This video has not been released yet.', 'NOT_RELEASED');
  }
  // A refused or vanished stream URL (403/404 while downloading): the download retries with an equivalent stream.
  if (text.includes('http error 403') || text.includes('forbidden') || /unable to download video data: http error 404/.test(text)) {
    return new HttpError(502, `${platform} refused to send this stream. Please try again or pick a different quality.`, 'YT_FORBIDDEN');
  }
  if (text.includes('requested format is not available')) {
    return new HttpError(400, 'That quality is no longer available for this video. Please pick another one.', 'FORMAT_GONE');
  }
  if (/video (is )?unavailable|not available|no longer available|been removed|does not exist|has been terminated/.test(text)) {
    return new HttpError(404, 'This video is unavailable. It may have been removed or blocked in this region.', 'UNAVAILABLE');
  }
  if (text.includes('enoent') || text.includes('no module named')) {
    return new HttpError(500, 'Server is missing yt-dlp. Install it with: pip install -r server/requirements.txt', 'SETUP');
  }
  return new HttpError(502, `Could not reach ${platform} for this video. Please try again.`, 'YT_ERROR');
}
