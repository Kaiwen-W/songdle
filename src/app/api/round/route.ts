import { NextRequest } from 'next/server';
import { createRound, toView } from '@/lib/round';
import { toErrorResponse } from '@/lib/errors';
import { parseDescriptor } from '@/lib/validate';
import type { GameMode } from '@/lib/types';

const MODES: GameMode[] = ['endless', 'set', 'daily'];

/** Round state is per-player and must never be cached (§2). */
export const dynamic = 'force-dynamic';

/**
 * Create a round (§6). Returns stage and unlocked duration only — never the
 * answer, and never a URL that identifies it.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      poolId?: unknown;
      mode?: unknown;
      /** Lets the server rebuild an evicted pool instead of erroring (§4). */
      descriptor?: unknown;
      /** Recently-answered keys, so songs don't recur. Ignored in daily mode. */
      recentKeys?: unknown;
    };

    if (typeof body.poolId !== 'string' || !body.poolId) {
      return Response.json({ error: 'bad-input', title: 'NO POOL', detail: 'poolId is required.' }, { status: 400 });
    }

    const { round } = await createRound({
      poolId: body.poolId,
      mode: MODES.includes(body.mode as GameMode) ? (body.mode as GameMode) : 'endless',
      // Validated, not cast: this can trigger a whole-pool rebuild.
      descriptor: body.descriptor ? parseDescriptor(body.descriptor) : undefined,
      recentKeys: Array.isArray(body.recentKeys)
        ? body.recentKeys.filter((k): k is string => typeof k === 'string')
        : undefined,
    });

    return Response.json(toView(round));
  } catch (e) {
    return toErrorResponse(e);
  }
}
