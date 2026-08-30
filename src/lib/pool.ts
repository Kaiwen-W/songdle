import 'server-only';
import { kv } from './kv';
import { POOL_CAP, SPOTIFY_EMBED_CAP, TTL } from './config';
import { AppError } from './errors';
import { capRoundRobin } from './dedupe';
import { fetchArtistTracks } from './artists';
import { poolIdFor } from './seed';
import { fetchEmbedPlaylist } from './spotify-embed';
import { getPlaylist, getPlaylistTracks, toPoolTrack } from './deezer';
import type { Pool, PoolDescriptor, PoolTrack } from './types';

/**
 * Pool construction and storage (§4).
 *
 * Pools carry metadata only. Nothing here resolves audio — a 300-track playlist
 * would be 300 ISRC lookups and 30 seconds under Deezer's rate limit, and a
 * round needs exactly one resolved track.
 */

export { capRoundRobin, dedupeTracks } from './dedupe';

// ------------------------------------------------------------------- building

/**
 * Spotify playlists are read through the embed page, not the Web API.
 *
 * The Web API 403s for this app key on every endpoint — see `spotify-embed.ts`
 * for the full finding — so `fetchPlaylistMeta`/`fetchPlaylistTracks` cannot
 * serve this path at all. They stay in `spotify.ts` for artist mode and for the
 * day the gate lifts; swapping this function back is the only change needed.
 */
async function buildSpotifyPlaylist(playlistId: string): Promise<Omit<Pool, 'id' | 'descriptor'>> {
  const { name, art, tracks } = await fetchEmbedPlaylist(playlistId);
  // The embed payload stops at 100 with no way to page past it, so a playlist
  // arriving exactly full is assumed truncated. The real length is unknowable
  // here — the embed never reports it.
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
    const usable = (page.data.data ?? []).filter((t) => t.preview).map(toPoolTrack);
    tracks.push(...usable);
    if (!page.data.next || !page.data.data?.length) break;
    index += page.data.data.length;
  }

  if (!tracks.length) throw new AppError('playlist-empty', `deezer playlist ${playlistId} had no playable tracks`);
  return {
    name: meta.data.title,
    art: meta.data.picture_medium,
    tracks,
    trimmed: total > tracks.length,
    sourceTotal: total || tracks.length,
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

export async function buildPool(descriptor: PoolDescriptor): Promise<Pool> {
  const id = poolIdFor(descriptor);
  const base =
    descriptor.kind === 'spotify-playlist'
      ? await buildSpotifyPlaylist(descriptor.playlistId)
      : descriptor.kind === 'deezer-playlist'
        ? await buildDeezerPlaylist(descriptor.playlistId)
        : await buildArtistPool(descriptor);

  const pool: Pool = { id, descriptor, ...base };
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
  return buildPool(fallback);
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
