import { applyMove } from '@/lib/round';
import { toErrorResponse } from '@/lib/errors';

export const dynamic = 'force-dynamic';

/** A skip consumes one slot and advances the ladder, same as a wrong guess (§7). */
export async function POST(_req: Request, ctx: { params: Promise<{ roundId: string }> }) {
  try {
    const { roundId } = await ctx.params;
    return Response.json(await applyMove(roundId, { type: 'skip' }));
  } catch (e) {
    return toErrorResponse(e);
  }
}
