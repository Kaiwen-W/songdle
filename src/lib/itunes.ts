import 'server-only';
import { itunesLimiter } from './limiter';
import { UPSTREAM_TIMEOUT_MS } from './config';
import { ITUNES_COUNTRY } from './config.server';

/**
 * iTunes Search API — tier 3 (§4). IP rate-limited to roughly 20 requests per
 * minute, which is exactly why it sits behind the two Deezer tiers.
 *
 * Unlike Deezer, preview URLs here are unsigned and stable (verified in
 * scripts/smoke.ts), so they can be cached directly rather than re-minted.
 */

export interface ItunesResult {
  trackName: string;
  artistName: string;
  collectionName?: string;
  trackTimeMillis?: number;
  previewUrl?: string;
  artworkUrl100?: string;
}

/**
 * Success carries results; failure is reported, never erased.
 *
 * Collapsing both into an empty array made "iTunes is down" and "iTunes has
 * never heard of this song" indistinguishable — so `resolveUncached` cached the
 * resulting tier-4 verdict for 30 days, marking a playable track dead on the
 * strength of an outage. That is the exact failure `cacheable` exists to
 * prevent; tier 3 simply had no way to signal it.
 */
export type ItunesOutcome =
  | { ok: true; results: ItunesResult[] }
  | { ok: false; reason: string };

export async function searchItunes(term: string, limit = 10): Promise<ItunesOutcome> {
  return itunesLimiter.run(async () => {
    try {
      const url =
        `https://itunes.apple.com/search?term=${encodeURIComponent(term)}` +
        `&media=music&entity=song&limit=${limit}&country=${ITUNES_COUNTRY}`;
      const res = await fetch(url, {
        cache: 'no-store',
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      // A rate-limit or outage response is a fact about the weather, not the
      // catalogue. Report it so the caller declines to cache the verdict.
      if (!res.ok) return { ok: false, reason: `http ${res.status}` };
      // iTunes serves JSON as text/javascript; res.json() copes, but a rate-limit
      // page is HTML and will throw, so parsing is guarded.
      const body = (await res.json()) as { results?: ItunesResult[] };
      return { ok: true, results: body.results ?? [] };
    } catch (e) {
      return { ok: false, reason: String(e) };
    }
  });
}
