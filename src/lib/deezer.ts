import 'server-only';
import { deezerLimiter } from './limiter';
import { UPSTREAM_TIMEOUT_MS } from './config';
import type { PoolTrack } from './types';

/**
 * Deezer public API client (§3b). No credentials required.
 *
 * The one rule that matters: Deezer reports failure as HTTP 200 with an error
 * envelope in the body, e.g.
 *   {"error":{"type":"DataException","message":"no data","code":800}}
 * Checking `response.ok` treats every miss as a success and every quota
 * rejection (code 4) as a valid track. Verified in scripts/smoke.ts (3b).
 *
 * Every read goes through `deezerGet`, which is the only place that check lives.
 */

export interface DeezerError {
  type: string;
  message: string;
  code: number;
}

export type DeezerResult<T> = { ok: true; data: T } | { ok: false; error: DeezerError };

export async function deezerGet<T>(path: string): Promise<DeezerResult<T>> {
  return deezerLimiter.run(async () => {
    let res: Response;
    try {
      res = await fetch(`https://api.deezer.com${path}`, {
        headers: { accept: 'application/json' },
        cache: 'no-store',
        // A timeout surfaces as a NetworkError below, which `isTransient`
        // already treats as weather rather than a catalogue fact.
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch (e) {
      return { ok: false, error: { type: 'NetworkError', message: String(e), code: -1 } };
    }

    if (!res.ok) {
      return { ok: false, error: { type: 'HttpError', message: `http ${res.status}`, code: res.status } };
    }

    let body: unknown;
    try {
      body = await res.json();
    } catch (e) {
      return { ok: false, error: { type: 'ParseError', message: String(e), code: -1 } };
    }

    if (body && typeof body === 'object' && 'error' in body) {
      const err = (body as { error: DeezerError | unknown }).error;
      // Deezer sometimes sends `"error":[]` on success-shaped payloads.
      if (err && !Array.isArray(err)) return { ok: false, error: err as DeezerError };
    }

    return { ok: true, data: body as T };
  });
}

/** Raw Deezer track. NOTE: `duration` is SECONDS, and the field is `preview`. */
export interface DeezerTrack {
  id: number;
  title: string;
  title_short?: string;
  artist: { id: number; name: string };
  album?: { id: number; title: string; cover_medium?: string; cover_small?: string };
  /** SECONDS, not milliseconds — normalise on ingest or every duration check fails. */
  duration: number;
  preview: string;
  /**
   * Territory-dependent. A false value does NOT reliably mean the preview is
   * unavailable, so we check `preview` directly and ignore this (§3b).
   */
  readable?: boolean;
  isrc?: string;
  rank?: number;
  release_date?: string;
}

/** Normalise a raw Deezer track into pool shape, converting seconds → ms. */
export function toPoolTrack(t: DeezerTrack): PoolTrack {
  return {
    source: 'dz',
    id: String(t.id),
    title: t.title_short || t.title,
    artist: t.artist.name,
    album: t.album?.title,
    art: t.album?.cover_medium || t.album?.cover_small,
    durationMs: t.duration * 1000,
    isrc: t.isrc,
    deezerId: t.id,
    popularity: t.rank,
    releaseDate: t.release_date,
  };
}

/** Identity resolution by ISRC — tier 1. Undocumented but stable (§1). */
export function getTrackByIsrc(isrc: string) {
  return deezerGet<DeezerTrack>(`/track/isrc:${encodeURIComponent(isrc)}`);
}

export function getTrack(deezerId: number) {
  return deezerGet<DeezerTrack>(`/track/${deezerId}`);
}

export function searchTracks(artist: string, title: string, limit = 5) {
  const q = `artist:"${artist.replace(/"/g, '')}" track:"${title.replace(/"/g, '')}"`;
  return deezerGet<{ data: DeezerTrack[] }>(`/search?q=${encodeURIComponent(q)}&limit=${limit}`);
}

// ------------------------------------------------------------ playlist ingest

export interface DeezerPlaylist {
  id: number;
  title: string;
  picture_medium?: string;
  nb_tracks: number;
  tracks?: { data: DeezerTrack[]; next?: string };
}

export function getPlaylist(playlistId: string) {
  return deezerGet<DeezerPlaylist>(`/playlist/${encodeURIComponent(playlistId)}`);
}

export function getPlaylistTracks(playlistId: string, index: number, limit: number) {
  return deezerGet<{ data: DeezerTrack[]; total: number; next?: string }>(
    `/playlist/${encodeURIComponent(playlistId)}/tracks?index=${index}&limit=${limit}`,
  );
}

export function searchArtists(query: string, limit = 10) {
  return deezerGet<{ data: { id: number; name: string; picture_medium?: string; nb_fan?: number }[] }>(
    `/search/artist?q=${encodeURIComponent(query)}&limit=${limit}`,
  );
}

export interface DeezerAlbumSummary {
  id: number;
  title: string;
  cover_medium?: string;
  nb_tracks?: number;
  record_type?: string;
  artist: { name: string };
}

export function searchAlbums(query: string, limit = 25) {
  return deezerGet<{ data: DeezerAlbumSummary[] }>(
    `/search/album?q=${encodeURIComponent(query)}&limit=${limit}`,
  );
}

export function getArtistTop(artistId: string, limit = 50) {
  return deezerGet<{ data: DeezerTrack[] }>(`/artist/${encodeURIComponent(artistId)}/top?limit=${limit}`);
}

export function getArtistAlbums(artistId: string, limit = 100) {
  return deezerGet<{ data: { id: number; title: string; record_type?: string; release_date?: string }[] }>(
    `/artist/${encodeURIComponent(artistId)}/albums?limit=${limit}`,
  );
}

export function getAlbumTracks(albumId: number) {
  return deezerGet<{ data: DeezerTrack[] }>(`/album/${albumId}/tracks?limit=100`);
}

/**
 * Accepts a Deezer playlist URL or a bare numeric id.
 * e.g. https://www.deezer.com/en/playlist/1234567890, deezer.com/playlist/123
 */
export function parseDeezerPlaylistInput(raw: string): string | null {
  const input = raw.trim();
  if (/^\d+$/.test(input)) return input;
  const m = input.match(/deezer\.com\/(?:[a-z]{2}\/)?playlist\/(\d+)/i);
  return m ? m[1] : null;
}
