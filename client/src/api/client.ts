import type { DownloadJob, VideoInfo } from '../types';

// Same-origin "/api" by default (Vite proxies it in dev; Express serves the app in prod).
export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '');

export interface DownloadRequest {
  videoId: string; // Instagram shortcode
  qualityId: string;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...init?.headers },
    });
  } catch {
    throw new ApiError("Can't reach the server. Check your internet connection and try again.", 0, 'NETWORK');
  }

  let body: any = null;
  try {
    body = await response.json();
  } catch {
    /* non-JSON */
  }

  if (!response.ok || body?.success === false) {
    throw new ApiError(body?.error || `Request failed (${response.status})`, response.status, body?.code);
  }
  return body.data as T;
}

const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

export const api = {
  analyzeInstagram: (url: string) => request<{ video: VideoInfo }>('/instagram', post({ url })),
  getInstagram: (code: string) => request<{ video: VideoInfo }>(`/instagram/${encodeURIComponent(code)}`),

  startDownload: (input: DownloadRequest) => request<DownloadJob>('/downloads', post(input)),
  getDownload: (id: string) => request<DownloadJob>(`/downloads/${id}`),
  cancelDownload: (id: string) => request<DownloadJob>(`/downloads/${id}/cancel`, post({})),
  downloadFileUrl: (id: string) => `${API_BASE_URL}/downloads/${id}/file`,
};

/** Starts a browser download for a URL without leaving the page. */
export function triggerBrowserDownload(url: string) {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
