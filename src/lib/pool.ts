import 'server-only';
import { kv } from './kv';
import { POOL_CAP, SMALL_POOL_WARNING, SPOTIFY_EMBED_CAP, TTL } from './config';
import { AppError } from './errors';
import { capRoundRobin } from './dedupe';
import { fetchArtistTracks } from './artists';
import { poolIdFor } from './seed';
import { fetchEmbedPlaylist } from './spotify-embed';
import { getPlaylist, getPlaylistTracks, toPoolTrack } from './deezer';
import { trackKey } from './types';
import type { Pool, PoolDescriptor, PoolTrack } from './types';
import type { ClientPool } from './client-types';

/**
 * Pool construction and storage (§4).
 *
 * Pools carry metadata only. Nothing here resolves audio — a 300-track playlist
 * would be 300 ISRC lookups and 30 seconds under Deezer's rate limit, and a
 * round needs exactly one resolved track.
 */

// ------------------------------------------------------------------- building

/**
 * Spotify playlists are read through the embed page, not the Web API.
 *
 * A playlist's true length is UNKNOWABLE here — verified 2026-08-30, do not
 * spend an afternoon on it a second time. The embed blob carries no count field
 * of any kind, only `trackList`, which stops at 100. The Web API's
 * `/v1/playlists/{id}` does return 200 now that the premium gate has lifted, but
 * development-mode restrictions strip the `tracks` object out of the response
 * entirely (absent even unmasked), and `/v1/playlists/{id}/tracks` — which does
 * report a total — still 403s. See the header in `spotify.ts`.
 *
 * So a playlist arriving exactly full is assumed truncated. That guess is the
 * best available and is wrong only for a playlist holding exactly
 * SPOTIFY_EMBED_CAP tracks, which `poolWarning` phrases around rather than
 * quoting a number it cannot stand behind.
 */
async function buildSpotifyPlaylist(playlistId: string): Promise<Omit<Pool, 'id' | 'descriptor'>> {
  const { name, art, tracks } = await fetchEmbedPlaylist(playlistId);
  return {
    name,
    art,
    tracks,
    trimmed: tracks.length >= SPOTIFY_EMBED_CAP,
    sourceTotal: tracks.length,
  };
}

async function buildDeezerPlaylist(playlistId: string): Promise<Omit<Pool, 'id' | 'descriptor'>> {
  const meta = await getPlaylist(playlistId);
  if (!meta.ok) {
    throw new AppError(
      meta.error.code === 800 ? 'playlist-not-found' : 'upstream',
      `deezer playlist ${playlistId}: ${meta.error.type} ${meta.error.message}`,
    );
  }

  const tracks: PoolTrack[] = [];
  let index = 0;
  let seen = 0;
  let total = meta.data.nb_tracks ?? 0;

  while (tracks.length < POOL_CAP) {
    const page = await getPlaylistTracks(playlistId, index, Math.min(100, POOL_CAP - tracks.length));
    if (!page.ok) {
      // A partial pool is still playable; only a first-page failure is fatal.
      if (!tracks.length) throw new AppError('upstream', `deezer playlist tracks: ${page.error.message}`);
      break;
    }
    total = page.data.total ?? total;
    // Deezer-native tracks arrive with `preview` already populated, so these
    // skip audio resolution entirely (§3b) — but only if they're playable.
    const page_ = page.data.data ?? [];
    seen += page_.length;
    tracks.push(...page_.filter((t) => t.preview).map(toPoolTrack));
    if (!page.data.next || !page_.length) break;
    index += page_.length;
  }

  if (!tracks.length) throw new AppError('playlist-empty', `deezer playlist ${playlistId} had no playable tracks`);
  return {
    name: meta.data.title,
    art: meta.data.picture_medium,
    tracks,
    // `trimmed` means the CAP cut the list short, not that tracks were dropped
    // for being unplayable. Conflating the two told a player whose 100-track
    // playlist had 12 preview-less tracks "trimmed to the first 88 of 100",
    // which is a different and wrong explanation.
    trimmed: total > seen,
    unplayable: seen - tracks.length,
    sourceTotal: total || seen,
  };
}

/**
 * Assemble an artist pool from per-artist track lists that have already been
 * fetched (see `assembleArtistPool` for why they arrive pre-fetched).
 */
export function combineArtistTracks(
  byArtist: PoolTrack[][],
  names: string[],
): Omit<Pool, 'id' | 'descriptor'> {
  const tracks = capRoundRobin(byArtist);
  if (!tracks.length) throw new AppError('playlist-empty', 'no tracks found for those artists');

  const totalAvailable = byArtist.reduce((n, l) => n + l.length, 0);
  return {
    name: names.join(', '),
    art: undefined,
    tracks,
    trimmed: totalAvailable > tracks.length,
    sourceTotal: totalAvailable,
  };
}

/**
 * Whole-pool artist build, used when rebuilding an evicted pool server-side.
 *
 * The interactive path does NOT come through here — it steps artist-by-artist
 * via /api/pool/artists so a ten-artist Deep build cannot exceed a serverless
 * function timeout (§8). This exists so a returning player's expired pool can
 * still be reconstructed from its descriptor.
 */
async function buildArtistPool(
  descriptor: Extract<PoolDescriptor, { kind: 'artists' }>,
): Promise<Omit<Pool, 'id' | 'descriptor'>> {
  const byArtist: PoolTrack[][] = [];
  const names: string[] = [];

  for (const artistId of descriptor.artistIds) {
    const tracks = await fetchArtistTracks(artistId, descriptor.depth, descriptor.source);
    byArtist.push(tracks);
    names.push(tracks[0]?.artist ?? artistId);
  }

  return combineArtistTracks(byArtist, names);
}

async function buildFor(descriptor: PoolDescriptor): Promise<Omit<Pool, 'id' | 'descriptor'>> {
  switch (descriptor.kind) {
    case 'spotify-playlist':
      return buildSpotifyPlaylist(descriptor.playlistId);
    case 'deezer-playlist':
      return buildDeezerPlaylist(descriptor.playlistId);
    case 'artists':
      return buildArtistPool(descriptor);
    default: {
      // Exhaustiveness check: adding a descriptor kind without a builder is a
      // compile error rather than an unrecognised shape falling into the last
      // branch and failing as a TypeError deep in an upstream client.
      const never: never = descriptor;
      throw new AppError('bad-input', `unknown descriptor kind: ${JSON.stringify(never)}`);
    }
  }
}

export async function buildPool(descriptor: PoolDescriptor): Promise<Pool> {
  const id = poolIdFor(descriptor);
  const pool: Pool = { id, descriptor, ...(await buildFor(descriptor)) };
  await kv().set(`pool:${id}`, pool, TTL.pool);
  return pool;
}

// -------------------------------------------------------------------- reading

/**
 * Read a pool, refreshing its TTL, and rebuild it if it has been evicted.
 *
 * A client can hold a poolId long after the server's copy expires — a tab left
 * open overnight is enough. Storing the descriptor alongside the pool is what
 * lets this rebuild transparently instead of 500ing on exactly the returning
 * players you most want to keep (§4).
 */
export async function getPool(poolId: string, fallback?: PoolDescriptor): Promise<Pool> {
  const hit = await kv().get<Pool>(`pool:${poolId}`);
  if (hit) {
    await kv().touch(`pool:${poolId}`, TTL.pool);
    return hit;
  }
  if (!fallback) throw new AppError('playlist-not-found', `pool ${poolId} expired and no descriptor to rebuild from`, 404);
  // The descriptor must actually describe the pool being asked for. Without
  // this a client could hand over a poolId and an unrelated descriptor and
  // silently be given a different pool than it requested.
  if (poolIdFor(fallback) !== poolId) {
    throw new AppError('bad-input', `descriptor does not hash to pool ${poolId}`);
  }
  return buildPool(fallback);
}

// ----------------------------------------------------------------- projection

/**
 * The only place a `Pool` becomes a response body — the pool-side counterpart
 * to `toView`. Both routes that return a pool go through here, so the wire
 * shape and the warning copy have one definition rather than three.
 */
export function toClientPool(pool: Pool): ClientPool {
  return {
    poolId: pool.id,
    descriptor: pool.descriptor,
    name: pool.name,
    art: pool.art,
    // Strip to what the autocomplete actually needs.
    tracks: pool.tracks.map((t) => ({ key: trackKey(t), title: t.title, artist: t.artist })),
    trimmed: pool.trimmed,
    sourceTotal: pool.sourceTotal,
    warning: poolWarning(pool),
  };
}

function poolWarning(pool: Pool): string | undefined {
  if (pool.tracks.length < SMALL_POOL_WARNING) {
    return `Only ${pool.tracks.length} tracks — songs will repeat quickly.`;
  }
  // Reported before the cap, because it explains a shortfall the player can see
  // and the cap does not.
  if (pool.unplayable) {
    return `${pool.unplayable} of ${pool.sourceTotal} tracks have no preview available, so they are not in the pool.`;
  }
  if (!pool.trimmed) return undefined;

  switch (pool.descriptor.kind) {
    case 'spotify-playlist':
      // The playlist's real length is unknowable (see buildSpotifyPlaylist), so
      // `sourceTotal` equals what arrived — quoting it would read "first 100 of 100".
      return `Spotify caps shared playlists at ${pool.tracks.length} tracks, so that is the pool.`;
    case 'artists':
      return `Trimmed to ${pool.tracks.length} of ${pool.sourceTotal} tracks, spread evenly across artists.`;
    default:
      return `Trimmed to the first ${pool.tracks.length} of ${pool.sourceTotal} tracks.`;
  }
}

/**
 * The frozen track list a daily round permutes over (§4).
 *
 * Without this, editing the underlying playlist mid-day shifts the permutation
 * and later players get a different answer than earlier ones — a silent failure
 * only visible when two people compare share grids. Written once per pool per
 * UTC date and never updated.
 */
export async function getDailySnapshot(pool: Pool, dateStamp: string): Promise<PoolTrack[]> {
  return kv().setIfAbsent<PoolTrack[]>(`daily:${pool.id}:${dateStamp}`, pool.tracks, TTL.daily);
}
