import { NextRequest } from 'next/server';
import { createRound, toView } from '@/lib/round';
import { toErrorResponse } from '@/lib/errors';
import type { GameMode, PoolDescriptor } from '@/lib/types';

/** Round state is per-player and must never be cached (§2). */
export const dynamic = 'force-dynamic';

/**
 * Create a round (§6). Returns stage and unlocked duration only — never the
 * answer, and never a URL that identifies it.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      poolId?: string;
      mode?: GameMode;
      /** Lets the server rebuild an evicted pool instead of erroring (§4). */
      descriptor?: PoolDescriptor;
      /** Recently-answered keys, so songs don't recur. Ignored in daily mode. */
      recentKeys?: string[];
    };

    if (!body.poolId) return Response.json({ error: 'bad-input', title: 'NO POOL', detail: 'poolId is required.' }, { status: 400 });

    const { round } = await createRound({
      poolId: body.poolId,
      mode: body.mode ?? 'endless',
      descriptor: body.descriptor,
      recentKeys: body.recentKeys,
    });

    return Response.json(toView(round));
  } catch (e) {
    return toErrorResponse(e);
  }
}
