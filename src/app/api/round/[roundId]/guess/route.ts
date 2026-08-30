import { NextRequest } from 'next/server';
import { applyMove } from '@/lib/round';
import { toErrorResponse } from '@/lib/errors';

export const dynamic = 'force-dynamic';

/**
 * Submit a guess (§6). The comparison happens server-side and nowhere else —
 * a client-side check could simply be patched out in the console.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ roundId: string }> }) {
  try {
    const { roundId } = await ctx.params;
    const body = (await req.json()) as { trackKey?: string; label?: string };
    if (!body.trackKey) {
      return Response.json({ error: 'bad-input', title: 'NO GUESS', detail: 'trackKey is required.' }, { status: 400 });
    }
    return Response.json(await applyMove(roundId, { type: 'guess', trackKey: body.trackKey, label: body.label }));
  } catch (e) {
    return toErrorResponse(e);
  }
}
