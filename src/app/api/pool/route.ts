import { NextRequest } from 'next/server';
import { buildPool, toClientPool } from '@/lib/pool';
import { AppError, toErrorResponse } from '@/lib/errors';
import { parseDeezerPlaylistInput } from '@/lib/deezer';
import { parseSpotifyPlaylistInput } from '@/lib/spotify';
import { parseDescriptor } from '@/lib/validate';
import type { PoolDescriptor } from '@/lib/types';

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
    const body = (await req.json()) as { input?: unknown; descriptor?: unknown };

    // A descriptor is an instruction to go and do upstream work, so it is
    // validated rather than cast — see lib/validate.ts.
    const descriptor: PoolDescriptor = body.descriptor
      ? parseDescriptor(body.descriptor)
      : descriptorFromInput(typeof body.input === 'string' ? body.input : '');

    return Response.json(toClientPool(await buildPool(descriptor)));
  } catch (e) {
    return toErrorResponse(e);
  }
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
