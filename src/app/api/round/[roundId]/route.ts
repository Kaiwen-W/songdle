import { loadRound, toView } from '@/lib/round';
import { toErrorResponse } from '@/lib/errors';

export const dynamic = 'force-dynamic';

/**
 * Current round state, so a mid-round refresh resumes rather than restarting
 * (§6). The projection in `toView` omits the answer while the round is in
 * progress and includes it once won or lost, so refreshing on the reveal screen
 * still shows the reveal.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ roundId: string }> }) {
  try {
    const { roundId } = await ctx.params;
    return Response.json(toView(await loadRound(roundId)));
  } catch (e) {
    return toErrorResponse(e);
  }
}
