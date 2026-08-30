import { NextRequest } from 'next/server';
import { buildPool } from '@/lib/pool';
import { AppError, toErrorResponse } from '@/lib/errors';
import { parseDeezerPlaylistInput } from '@/lib/deezer';
import { parseSpotifyPlaylistInput } from '@/lib/spotify';
import { SMALL_POOL_WARNING } from '@/lib/config';
import { trackKey } from '@/lib/types';
import type { Pool, PoolDescriptor } from '@/lib/types';
import type { ClientPool } from '@/lib/client-types';

/** Touches upstream services and cached pool state; never a static response. */
export const dynamic = 'force-dynamic';

/**
 * Build a pool from a pasted playlist link (§8).
 *
 * Metadata only — no audio is resolved here. A 300-track playlist would be 300
 * ISRC lookups and ~30s under Deezer's rate limit, and a round needs exactly
 * one resolved track (§4).
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as { input?: string; descriptor?: PoolDescriptor };

    const descriptor = body.descriptor ?? descriptorFromInput(body.input ?? '');
    const pool = await buildPool(descriptor);

    const payload: ClientPool = {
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

    return Response.json(payload);
  } catch (e) {
    return toErrorResponse(e);
  }
}

function poolWarning(pool: Pool): string | undefined {
  if (pool.tracks.length < SMALL_POOL_WARNING) {
    return `Only ${pool.tracks.length} tracks — songs will repeat quickly.`;
  }
  if (!pool.trimmed) return undefined;

  // Spotify's embed payload never reports the playlist's real length, so
  // `sourceTotal` equals what arrived. Quoting it would read "first 100 of 100".
  if (pool.descriptor.kind === 'spotify-playlist') {
    return `Spotify caps shared playlists at ${pool.tracks.length} tracks, so that is the pool.`;
  }
  return `Trimmed to the first ${pool.tracks.length} of ${pool.sourceTotal} tracks.`;
}

/** Work out which service a pasted link belongs to. */
function descriptorFromInput(input: string): PoolDescriptor {
  const deezerId = parseDeezerPlaylistInput(input);
  if (deezerId) return { kind: 'deezer-playlist', playlistId: deezerId };

  // Spotify playlists resolve through the public embed page, which needs no
  // credentials — so there is deliberately no configuration check here.
  const spotifyId = parseSpotifyPlaylistInput(input);
  if (spotifyId) return { kind: 'spotify-playlist', playlistId: spotifyId };

  throw new AppError('bad-input', `unrecognised playlist input: ${input.slice(0, 80)}`);
}
