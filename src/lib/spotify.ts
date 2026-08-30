import 'server-only';
import { spotifyLimiter } from './limiter';
import { POOL_CAP, TTL, UPSTREAM_TIMEOUT_MS } from './config';
import { SPOTIFY_MARKET } from './config.server';
import { AppError } from './errors';
import type { PoolTrack } from './types';

/**
 * Spotify Web API via server-side client credentials (§3a).
 *
 * Spotify supplies metadata only. It cannot supply audio: `preview_url` was
 * removed for apps registered after November 2024, and the Web Playback SDK
 * needs a Premium listener and runs only in the browser (§1).
 */

// --------------------------------------------------------------------- tokens

let tokenCache: { value: string; expiresAt: number } | null = null;
/**
 * The in-flight token request, so N concurrent cold callers make one POST
 * rather than N. Caching the value alone leaves a window where every caller
 * sees an empty cache at once.
 */
let tokenInFlight: Promise<string> | null = null;

export const spotifyConfigured = () =>
  Boolean(process.env.SPOTIFY_CLIENT_ID && process.env.SPOTIFY_CLIENT_SECRET);

async function fetchToken(): Promise<string> {
  const id = process.env.SPOTIFY_CLIENT_ID;
  const secret = process.env.SPOTIFY_CLIENT_SECRET;
  if (!id || !secret) throw new AppError('not-configured', 'missing Spotify credentials', 500);

  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
    cache: 'no-store',
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new AppError('upstream', `token ${res.status}: ${JSON.stringify(body)}`, 502);

  // Refresh at ~3300s of a 3600s lifetime (§3a).
  tokenCache = { value: body.access_token, expiresAt: Date.now() + TTL.spotifyToken * 1000 };
  return tokenCache.value;
}

async function getToken(): Promise<string> {
  if (tokenCache && Date.now() < tokenCache.expiresAt) return tokenCache.value;
  // A failed request must not poison the slot for every later caller.
  tokenInFlight ??= fetchToken().finally(() => {
    tokenInFlight = null;
  });
  return tokenInFlight;
}

async function api<T>(path: string): Promise<T> {
  return spotifyLimiter.run(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      // Re-read the token each attempt: a 429 backoff can sleep up to 30s per
      // attempt, which is long enough for a cached token to expire mid-loop.
      const token = await getToken();
      const res = await fetch(`https://api.spotify.com${path}`, {
        headers: { authorization: `Bearer ${token}` },
        cache: 'no-store',
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });

      if (res.status === 429) {
        // Rolling ~30s window; honour Retry-After and hold the whole bucket back
        // so parallel callers don't keep hammering it (§3a.4).
        const wait = Math.min(30_000, (Number(res.headers.get('retry-after')) || 2) * 1000);
        spotifyLimiter.pauseFor(wait);
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }

      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new AppError('upstream', `spotify ${res.status} ${path}: ${JSON.stringify(body).slice(0, 300)}`, 502);
      }
      return body as T;
    }
    throw new AppError('rate-limited', `spotify rate limited: ${path}`, 429);
  });
}

/** Like `api`, but surfaces the HTTP status so callers can classify 404 vs 401. */
async function apiRaw<T>(path: string): Promise<{ status: number; body: T }> {
  const token = await getToken();
  return spotifyLimiter.run(async () => {
    const res = await fetch(`https://api.spotify.com${path}`, {
      headers: { authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body: body as T };
  });
}

// ---------------------------------------------------------------- input parse

/**
 * Accepts (§3a.2): a full URL with `?si=`, a URL without it, `spotify:playlist:{id}`,
 * and a bare 22-character ID.
 */
export function parseSpotifyPlaylistInput(raw: string): string | null {
  const input = raw.trim();
  if (/^[A-Za-z0-9]{22}$/.test(input)) return input;

  const uri = input.match(/^spotify:playlist:([A-Za-z0-9]{22})$/);
  if (uri) return uri[1];

  const url = input.match(/open\.spotify\.com\/(?:[a-z-]+\/)?playlist\/([A-Za-z0-9]{22})/);
  if (url) return url[1];

  return null;
}

// ------------------------------------------------------------------ raw types

interface SpotifyTrack {
  id: string | null;
  name: string;
  artists: { id: string; name: string }[];
  album?: { id: string; name: string; images?: { url: string; width: number }[]; release_date?: string };
  duration_ms: number;
  is_local?: boolean;
  type?: string;
  popularity?: number;
  external_ids?: { isrc?: string };
}

interface PlaylistTracksPage {
  items: { track: SpotifyTrack | null }[];
  next: string | null;
  total: number;
}

/** Smallest image at or above 200px, else the smallest available. */
function pickArt(images?: { url: string; width: number }[]): string | undefined {
  if (!images?.length) return undefined;
  const sorted = [...images].sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  return (sorted.find((i) => (i.width ?? 0) >= 200) ?? sorted[sorted.length - 1]).url;
}

function toPoolTrack(t: SpotifyTrack): PoolTrack {
  return {
    source: 'sp',
    id: t.id!,
    title: t.name,
    artist: t.artists.map((a) => a.name).join(', '),
    album: t.album?.name,
    art: pickArt(t.album?.images),
    durationMs: t.duration_ms,
    isrc: t.external_ids?.isrc,
    popularity: t.popularity,
    releaseDate: t.album?.release_date,
  };
}

/** §3a.3 — playlists contain nulls, local files, and podcast episodes. */
function isUsable(t: SpotifyTrack | null): t is SpotifyTrack {
  return Boolean(t && t.id && !t.is_local && (t.type ?? 'track') === 'track');
}

// ------------------------------------------------------------ playlist ingest
//
// STILL UNREACHABLE — but for a different reason than it used to be. Read this
// before "restoring" the Web API playlist path; the premium gate is gone and it
// is tempting to assume that changed something here. It did not.
//
// The gate ("403 Active premium subscription required for the owner of the app")
// that once closed EVERY endpoint HAS LIFTED. Measured 2026-08-30, client
// credentials, Premium active on the app owner:
//
//   /v1/search (incl. type=track)     200
//   /v1/artists/{id} · /albums        200
//   /v1/albums/{id} · /{id}/tracks    200
//   /v1/tracks/{id}   (single)        200
//   /v1/playlists/{id}                200  <- but see below
//   /v1/playlists/{id}/tracks         403
//   /v1/artists/{id}/top-tracks       403
//   /v1/{tracks,albums,artists}?ids=  403  (EVERY batch endpoint)
//   preview_url on a 200 track        null
//
// The blocked ones return a bare {"status":403,"message":"Forbidden"}, not the
// premium message — a second gate (development-mode restrictions) that Premium
// does not lift. Extended quota mode would.
//
// `fetchPlaylistMeta` returns 200 and is still USELESS for the one thing worth
// having: dev mode strips the `tracks` object out of the playlist object
// entirely — absent even with no `fields` mask — so it cannot report a
// playlist's length. `?fields=tracks(total)` comes back as `{}`. The embed blob
// carries no count either. A Spotify playlist's true length is therefore
// unknowable; pool.ts documents what that costs. Do not re-derive this.
//
// `fetchPlaylistTracks` would 403 if called. Tracks come from
// `spotify-embed.ts`, which is now the permanent source, not a stopgap.
//
// Nothing calls either function, so neither `tsc` nor ESLint will tell you if
// they rot against an API change, and `npm run smoke` assertions 2/5/6 cannot
// clear while the dev-mode gate is up. Re-verify before trusting this code. In
// particular `ISRC_COVERAGE_FLOOR`'s fallback has never executed against real
// data.

/**
 * The §0.2 fields mask. The nested `external_ids(isrc)` syntax is the single
 * most likely thing in this spec to be wrong, so `fetchPlaylistTracks` verifies
 * it against the first page at runtime and falls back to the unmasked payload
 * if ISRCs come back missing — the remedy §0.2 prescribes.
 */
const FIELDS =
  'items(track(id,name,artists(id,name),album(id,name,images,release_date),duration_ms,is_local,type,popularity,external_ids(isrc))),next,total';

/** Below this ISRC coverage on page one, the mask is presumed broken. */
const ISRC_COVERAGE_FLOOR = 0.5;

export interface SpotifyPlaylistMeta {
  name: string;
  art?: string;
  total: number;
  owner: string;
}

export async function fetchPlaylistMeta(playlistId: string): Promise<SpotifyPlaylistMeta> {
  const { status, body } = await apiRaw<{
    name: string;
    images?: { url: string; width: number }[];
    tracks: { total: number };
    owner: { id: string; display_name?: string };
    public?: boolean;
  }>(`/v1/playlists/${playlistId}?fields=name,images,tracks(total),owner(id,display_name),public`);

  if (status === 404) {
    // A dev-mode app gets 404 on Spotify-owned editorial playlists just as it
    // does on a genuinely missing one, so classify by id shape: Spotify's
    // algorithmic and editorial playlists all start `37i9dQZF`.
    throw new AppError(
      playlistId.startsWith('37i9dQZF') ? 'playlist-editorial' : 'playlist-not-found',
      `playlist ${playlistId} returned 404`,
      404,
    );
  }
  if (status === 401 || status === 403) {
    throw new AppError('playlist-private', `playlist ${playlistId} returned ${status}`, 403);
  }
  if (status !== 200) throw new AppError('upstream', `playlist meta ${status}`, 502);

  return {
    name: body.name,
    art: pickArt(body.images),
    total: body.tracks?.total ?? 0,
    owner: body.owner?.display_name || body.owner?.id || 'unknown',
  };
}

/**
 * Paginate a playlist into pool tracks. Metadata only — no audio resolution
 * happens here, by design (§4, "Resolve lazily").
 *
 * Above {@link POOL_CAP} this takes the FIRST 500 in playlist order, never a
 * random sample: a sample would give two people pasting the same link different
 * pools, which breaks daily mode and makes shared scores meaningless (§3a.5).
 */
export async function fetchPlaylistTracks(playlistId: string): Promise<{
  tracks: PoolTrack[];
  total: number;
  trimmed: boolean;
  usedFieldsMask: boolean;
}> {
  const tracks: PoolTrack[] = [];
  let offset = 0;
  let total = 0;
  let useMask = true;
  let maskChecked = false;

  while (tracks.length < POOL_CAP) {
    const limit = Math.min(100, POOL_CAP - tracks.length);
    const maskParam = useMask ? `&fields=${encodeURIComponent(FIELDS)}` : '';
    const page = await api<PlaylistTracksPage>(
      `/v1/playlists/${playlistId}/tracks?limit=${limit}&offset=${offset}&market=${SPOTIFY_MARKET}${maskParam}`,
    );
    total = page.total ?? total;

    const usable = page.items.map((i) => i.track).filter(isUsable);

    // Verify the risky fields mask once, against real data. If ISRC coverage on
    // page one is implausibly low, the nested syntax is not doing what §0.2
    // assumed — drop the mask and redo this page unmasked.
    if (useMask && !maskChecked && usable.length >= 5) {
      maskChecked = true;
      const coverage = usable.filter((t) => t.external_ids?.isrc).length / usable.length;
      if (coverage < ISRC_COVERAGE_FLOOR) {
        console.warn(
          `[spotify] fields mask yielded ${(coverage * 100).toFixed(0)}% ISRC coverage on ` +
            `playlist ${playlistId}; dropping the mask and refetching unmasked.`,
        );
        useMask = false;
        continue; // same offset, no mask
      }
    }

    tracks.push(...usable.map(toPoolTrack));

    if (!page.next || page.items.length === 0) break;
    offset += page.items.length;
  }

  return { tracks, total, trimmed: total > tracks.length, usedFieldsMask: useMask };
}

// -------------------------------------------------------------- artist ingest

export interface SpotifyArtist {
  id: string;
  name: string;
  art?: string;
  followers?: number;
  genres?: string[];
}

export async function searchArtists(query: string, limit = 10): Promise<SpotifyArtist[]> {
  const body = await api<{
    artists: {
      items: { id: string; name: string; images?: { url: string; width: number }[]; followers?: { total: number }; genres?: string[] }[];
    };
  }>(`/v1/search?type=artist&q=${encodeURIComponent(query)}&limit=${limit}&market=${SPOTIFY_MARKET}`);

  return body.artists.items.map((a) => ({
    id: a.id,
    name: a.name,
    art: pickArt(a.images),
    followers: a.followers?.total,
    genres: a.genres,
  }));
}

export async function fetchArtist(artistId: string): Promise<SpotifyArtist> {
  const a = await api<{ id: string; name: string; images?: { url: string; width: number }[] }>(
    `/v1/artists/${artistId}`,
  );
  return { id: a.id, name: a.name, art: pickArt(a.images) };
}

/** Top tracks come back as full track objects, so ISRCs are already present. */
export async function fetchArtistTopTracks(artistId: string): Promise<PoolTrack[]> {
  const body = await api<{ tracks: SpotifyTrack[] }>(
    `/v1/artists/${artistId}/top-tracks?market=${SPOTIFY_MARKET}`,
  );
  return body.tracks.filter(isUsable).map(toPoolTrack);
}

/**
 * Album- and deep-mode track collection.
 *
 * CRITICAL (§3a): album track listings return *simplified* track objects with
 * no `external_ids` field at all. Without the batched `/v1/tracks?ids=`
 * follow-up below, every artist-mode pool silently degrades to fuzzy matching
 * with no error surfacing anywhere.
 */
export async function fetchArtistAlbumTracks(
  artistId: string,
  depth: 'albums' | 'deep',
): Promise<PoolTrack[]> {
  const groups = depth === 'deep' ? 'album,single' : 'album';
  const albums = await api<{
    items: { id: string; name: string; album_type: string; release_date?: string }[];
  }>(
    `/v1/artists/${artistId}/albums?include_groups=${groups}&limit=50&market=${SPOTIFY_MARKET}`,
  );

  // Fetch albums in batches of 20 to get their track listings.
  const albumIds = albums.items.map((a) => a.id);
  const trackIds: string[] = [];
  const releaseByTrack = new Map<string, string>();

  for (let i = 0; i < albumIds.length; i += 20) {
    const batch = albumIds.slice(i, i + 20);
    const body = await api<{
      albums: {
        release_date?: string;
        tracks: { items: { id: string | null; type?: string; is_local?: boolean }[] };
      }[];
    }>(`/v1/albums?ids=${batch.join(',')}&market=${SPOTIFY_MARKET}`);

    for (const album of body.albums ?? []) {
      for (const t of album.tracks?.items ?? []) {
        if (!t.id || t.is_local || (t.type ?? 'track') !== 'track') continue;
        trackIds.push(t.id);
        if (album.release_date) releaseByTrack.set(t.id, album.release_date);
      }
    }
  }

  // The follow-up that supplies the missing ISRCs. Max 50 ids per call.
  const unique = [...new Set(trackIds)];
  const full: PoolTrack[] = [];
  for (let i = 0; i < unique.length; i += 50) {
    const batch = unique.slice(i, i + 50);
    const body = await api<{ tracks: (SpotifyTrack | null)[] }>(
      `/v1/tracks?ids=${batch.join(',')}&market=${SPOTIFY_MARKET}`,
    );
    for (const t of body.tracks ?? []) {
      if (!isUsable(t)) continue;
      const pt = toPoolTrack(t);
      pt.releaseDate ??= releaseByTrack.get(t.id!);
      full.push(pt);
    }
  }
  return full;
}
