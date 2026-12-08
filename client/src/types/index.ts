export interface VideoQuality {
  id: string;
  height: number;
  label: string;
  videoFormatId: string;
  muxed: boolean;
  videoSizeBytes: number | null;
}

export interface AudioTrack {
  id: string;
  language: string | null;
  label: string;
  isOriginal: boolean;
  sizeBytes: number | null;
}

/** An Instagram reel / video post and its download options. */
export interface VideoInfo {
  id: string; // shortcode
  title: string;
  channel: string; // @username
  duration: number;
  thumbnail: string;
  url: string;
  qualities: VideoQuality[];
  audioTracks: AudioTrack[];
}

export type DownloadStatus = 'queued' | 'downloading' | 'processing' | 'completed' | 'failed' | 'cancelled';

export interface DownloadJob {
  id: string;
  videoId: string;
  title: string;
  qualityId: string;
  status: DownloadStatus;
  phase: string | null;
  progress: number;
  speedBps: number | null;
  etaSeconds: number | null;
  fileName: string | null;
  fileSize: number | null;
  error: string | null;
}
