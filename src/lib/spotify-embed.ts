import 'server-only';
import { spotifyEmbedLimiter } from './limiter';
import { UPSTREAM_TIMEOUT_MS } from './config';
import { AppError } from './errors';
import type { PoolTrack } from './types';

/**
 * Spotify playlist ingest without the Web API.
 *
 * The Web API is closed to this app key: the client-credentials token request
 * succeeds, then every endpoint returns
 * `403 Active premium subscription required for the owner of the app`. Spotify
 * now gates all Web API access on the account that *owns the app* holding an
 * active Premium subscription, so `src/lib/spotify.ts` cannot serve a playlist.
 *
 * The public embed page is not gated. It ships a `__NEXT_DATA__` blob carrying
 * the playlist name, cover art, and up to 100 tracks — each with a title,
 * artist, duration, and an unsigned `p.scdn.co` preview MP3. That is everything
 * the game needs, with no credentials at all, and it works on Spotify's own
 * editorial playlists that the Web API refuses outright.
 *
 * This is an undocumented endpoint, in the same risk class as Deezer's
 * `/track/isrc:`. Every assumption about its shape is confined to this file, so
 * a change upstream breaks one module and surfaces as a typed error rather than
 * a crash. `npm run smoke` asserts the shape against the live page.
 */

/**
 * The embed page renders as a browser page; a default fetch user-agent gets a
 * different (and sometimes track-less) payload back.
 */
const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const NEXT_DATA = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/;

/** Only the fields this module actually reads. */
interface EmbedTrack {
  uri?: string;
  title?: string;
  subtitle?: string;
  duration?: number;
  isPlayable?: boolean;
  audioPreview?: { url?: string };
}

interface EmbedEntity {
  type?: string;
  name?: string;
  coverArt?: { sources?: { url?: string }[] };
  trackList?: EmbedTrack[];
}

export interface EmbedPlaylist {
  name: string;
  art?: string;
  tracks: PoolTrack[];
}

/** `spotify:track:4rzfv0JLZfVhOhbSQ8o5jZ` -> the bare id. */
function trackIdFromUri(uri?: string): string | null {
  const m = uri?.match(/^spotify:track:([A-Za-z0-9]{22})$/);
  return m ? m[1] : null;
}

async function fetchEntity(playlistId: string): Promise<EmbedEntity> {
  const res = await spotifyEmbedLimiter.run(() =>
    fetch(`https://open.spotify.com/embed/playlist/${playlistId}`, {
      headers: { 'user-agent': BROWSER_UA, accept: 'text/html' },
      cache: 'no-store',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    }),
  );

  if (res.status === 404) {
    throw new AppError('playlist-not-found', `embed 404 for playlist ${playlistId}`, 404);
  }
  if (!res.ok) {
    throw new AppError('upstream', `embed ${res.status} for playlist ${playlistId}`, 502);
  }

  const html = await res.text();
  const match = html.match(NEXT_DATA);
  if (!match) {
    // The page rendered but without the data blob — the shape this module reads
    // has changed. Loud and specific, so it isn't mistaken for a dead playlist.
    throw new AppError('upstream', `embed page for ${playlistId} carried no __NEXT_DATA__ blob`, 502);
  }

  let entity: EmbedEntity | undefined;
  try {
    entity = JSON.parse(match[1])?.props?.pageProps?.state?.data?.entity;
  } catch {
    throw new AppError('upstream', `embed __NEXT_DATA__ for ${playlistId} was not valid JSON`, 502);
  }

  // A deleted or private playlist still renders a page, but with no entity to
  // speak of — that is the only signal available here.
  if (!entity || !entity.trackList) {
    throw new AppError('playlist-not-found', `embed for ${playlistId} had no playlist entity`, 404);
  }
  return entity;
}

/**
 * Read a public Spotify playlist through its embed page.
 *
 * Returns at most 100 tracks, because the embed payload itself stops there —
 * `offset` and `limit` query params are accepted and ignored, so there is no
 * pagination to reach past it. `SPOTIFY_EMBED_CAP` in config.ts records that
 * ceiling; callers surface it to the player rather than pretending the pool is
 * the whole playlist.
 */
export async function fetchEmbedPlaylist(playlistId: string): Promise<EmbedPlaylist> {
  const entity = await fetchEntity(playlistId);

  const tracks: PoolTrack[] = [];
  for (const t of entity.trackList ?? []) {
    const id = trackIdFromUri(t.uri);
    if (!id || !t.title || !t.duration) continue;

    tracks.push({
      source: 'sp',
      id,
      title: t.title,
      // The embed flattens all credited artists into one display string.
      artist: t.subtitle ?? '',
      durationMs: t.duration,
      // Unsigned and stable, unlike Deezer's — see resolveAudio's tier 0.
      previewUrl: t.audioPreview?.url || undefined,
    });
  }

  if (!tracks.length) {
    throw new AppError('playlist-empty', `embed for ${playlistId} yielded no usable tracks`);
  }

  return {
    name: entity.name || 'Spotify playlist',
    art: entity.coverArt?.sources?.[0]?.url,
    tracks,
  };
}
