import { NextRequest } from 'next/server';
import { kv } from '@/lib/kv';
import { TTL } from '@/lib/config';
import { fetchArtistTracks } from '@/lib/artists';
import { combineArtistTracks, toClientPool } from '@/lib/pool';
import { poolIdFor } from '@/lib/seed';
import { AppError, toErrorResponse } from '@/lib/errors';
import { parseArtistList, parseDepth, parseIndex, parseSource } from '@/lib/validate';
import type { Pool, PoolDescriptor, PoolTrack } from '@/lib/types';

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
    const body = (await req.json()) as Record<string, unknown>;

    const artists = parseArtistList(body.artists);
    const depth = parseDepth(body.depth);
    const source = parseSource(body.source);
    // Range-checked, not defaulted: an index past the end writes a hole into
    // `byArtist`, and holes survive `map(l => l ?? [])` to crash the combine.
    const index = parseIndex(body.index, artists.length);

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

    // Steps must be sequenced, not merely in range. Accepting step N without
    // 0..N-1 present does not crash any more, but it silently publishes a pool
    // built from a subset of the artists while still naming all of them — a
    // wrong answer is worse than the 502 this used to produce. A genuine retry
    // of a step whose predecessors are stored still passes.
    const missing = Array.from({ length: index }, (_, i) => i).filter((i) => !state.byArtist[i]);
    if (missing.length) {
      throw new AppError(
        'build-out-of-sequence',
        `step ${index} requested but steps ${missing.join(',')} are missing; restart the build at index 0`,
      );
    }

    // Fetch exactly one artist per request.
    const artist = artists[index];
    state.byArtist[index] = await fetchArtistTracks(artist.id, depth, source);
    state.names[index] = artist.name;

    const done = index + 1 >= artists.length;
    if (!done) {
      await kv().set(buildKey, state, TTL.build);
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
    //
    // Both arrays are materialised densely by index. A retried or out-of-order
    // step leaves the stored arrays sparse, and `Array.prototype.map` preserves
    // holes — so `map(l => l ?? [])` did not fill them, and `names.filter(Boolean)`
    // compacted them, sliding every name onto the wrong artist.
    const combined = combineArtistTracks(
      Array.from({ length: artists.length }, (_, i) => state.byArtist[i] ?? []),
      Array.from({ length: artists.length }, (_, i) => state.names[i] ?? artists[i].name),
    );
    const pool: Pool = { id: poolId, descriptor, ...combined };
    await kv().set(`pool:${poolId}`, pool, TTL.pool);
    await kv().del(buildKey);

    return Response.json({
      done: true,
      index,
      total: artists.length,
      pool: toClientPool(pool),
    });
  } catch (e) {
    return toErrorResponse(e);
  }
}
