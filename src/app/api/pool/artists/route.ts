import { NextRequest } from 'next/server';
import { kv } from '@/lib/kv';
import { TTL, SMALL_POOL_WARNING } from '@/lib/config';
import { fetchArtistTracks } from '@/lib/artists';
import { combineArtistTracks } from '@/lib/pool';
import { poolIdFor } from '@/lib/seed';
import { toErrorResponse } from '@/lib/errors';
import { trackKey } from '@/lib/types';
import type { ArtistDepth, Pool, PoolDescriptor, PoolTrack, Source } from '@/lib/types';
import type { ClientPool } from '@/lib/client-types';

export const dynamic = 'force-dynamic';

/**
 * Incremental artist-pool building (§8).
 *
 * One artist per request, driven by the client so it can show real progress.
 * A ten-artist Deep pool is hundreds of upstream calls; doing it in a single
 * handler would blow past a serverless function timeout. Partial results
 * accumulate in the KV under the pool's own id, so a dropped step can simply be
 * retried rather than restarting the build.
 */

interface BuildState {
  descriptor: Extract<PoolDescriptor, { kind: 'artists' }>;
  names: string[];
  byArtist: PoolTrack[][];
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      artists?: { id: string; name: string }[];
      depth?: ArtistDepth;
      source?: Source;
      /** Which artist to fetch on this call. */
      index?: number;
    };

    const artists = body.artists ?? [];
    const depth = body.depth ?? 'hits';
    const source = body.source ?? 'dz';
    const index = body.index ?? 0;

    if (!artists.length) {
      return Response.json({ error: 'bad-input', title: 'NO ARTISTS', detail: 'Pick at least one artist.' }, { status: 400 });
    }

    const descriptor: Extract<PoolDescriptor, { kind: 'artists' }> = {
      kind: 'artists',
      source,
      artistIds: artists.map((a) => a.id),
      depth,
    };
    const poolId = poolIdFor(descriptor);
    const buildKey = `build:${poolId}`;

    const state =
      (index > 0 ? await kv().get<BuildState>(buildKey) : null) ??
      ({ descriptor, names: [], byArtist: [] } satisfies BuildState);

    // Fetch exactly one artist per request.
    const artist = artists[index];
    const tracks = await fetchArtistTracks(artist.id, depth, source);
    state.byArtist[index] = tracks;
    state.names[index] = artist.name;

    const done = index + 1 >= artists.length;
    if (!done) {
      await kv().set(buildKey, state, TTL.pool);
      return Response.json({
        done: false,
        index,
        total: artists.length,
        artist: artist.name,
        tracksSoFar: state.byArtist.reduce((n, l) => n + (l?.length ?? 0), 0),
      });
    }

    // Final step: cap round-robin across artists so a prolific one can't crowd
    // the others out, then publish the pool under its stable id.
    const combined = combineArtistTracks(
      state.byArtist.map((l) => l ?? []),
      state.names.filter(Boolean),
    );
    const pool: Pool = { id: poolId, descriptor, ...combined };
    await kv().set(`pool:${poolId}`, pool, TTL.pool);
    await kv().del(buildKey);

    const payload: ClientPool = {
      poolId,
      descriptor,
      name: pool.name,
      art: pool.art,
      tracks: pool.tracks.map((t) => ({ key: trackKey(t), title: t.title, artist: t.artist })),
      trimmed: pool.trimmed,
      sourceTotal: pool.sourceTotal,
      warning:
        pool.tracks.length < SMALL_POOL_WARNING
          ? `Only ${pool.tracks.length} tracks — songs will repeat quickly.`
          : pool.trimmed
            ? `Trimmed to ${pool.tracks.length} of ${pool.sourceTotal} tracks, spread evenly across artists.`
            : undefined,
    };

    return Response.json({ done: true, index, total: artists.length, pool: payload });
  } catch (e) {
    return toErrorResponse(e);
  }
}
