import { loadRound } from '@/lib/round';
import { mintPreviewUrl } from '@/lib/resolve';
import { toErrorResponse } from '@/lib/errors';
import { AUDIO_TIMEOUT_MS } from '@/lib/config';

export const dynamic = 'force-dynamic';

/**
 * Stream the round's preview audio (§6).
 *
 * Three things this route is responsible for:
 *
 * 1. **Opacity.** The client only ever sees `/api/audio/{roundId}`. The origin
 *    CDN path and the track name never reach the browser, so the Network tab
 *    does not give the answer away.
 * 2. **CORS.** Deezer's and Apple's CDNs send no permissive CORS headers, so a
 *    direct browser fetch would block `decodeAudioData`. Same-origin proxying
 *    is what makes Web Audio playback possible at all (§4).
 * 3. **Freshness.** The URL is minted per request. Deezer signs preview URLs
 *    for ~15 minutes and 403s once stale, so a round left open past that would
 *    otherwise break on replay.
 *
 * Bytes are streamed straight through, never buffered to disk or re-hosted (§14).
 */
export async function GET(req: Request, ctx: { params: Promise<{ roundId: string }> }) {
  try {
    const { roundId } = await ctx.params;
    const round = await loadRound(roundId);

    const url = await mintPreviewUrl(round.audio);
    if (!url) {
      return Response.json(
        { error: 'no-playable-tracks', title: 'AUDIO UNAVAILABLE', detail: 'This round has no playable audio.' },
        { status: 404 },
      );
    }

    // Forward Range so the browser can seek without pulling the whole clip twice.
    const range = req.headers.get('range');
    const upstream = await fetch(url, {
      headers: range ? { range } : undefined,
      cache: 'no-store',
      // Longer than the metadata budget: this is a streaming read of ~480KB.
      signal: AbortSignal.timeout(AUDIO_TIMEOUT_MS),
    });

    if (!upstream.ok || !upstream.body) {
      return Response.json(
        { error: 'upstream', title: 'AUDIO UNAVAILABLE', detail: 'The preview could not be fetched.' },
        { status: 502 },
      );
    }

    const headers = new Headers({
      'content-type': upstream.headers.get('content-type') ?? 'audio/mpeg',
      // Round-scoped and short-lived; must never land in a shared cache.
      'cache-control': 'private, no-store',
      'accept-ranges': 'bytes',
    });
    for (const h of ['content-length', 'content-range'] as const) {
      const v = upstream.headers.get(h);
      if (v) headers.set(h, v);
    }

    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (e) {
    return toErrorResponse(e);
  }
}
