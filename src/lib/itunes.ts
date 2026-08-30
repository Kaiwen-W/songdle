import 'server-only';
import { itunesLimiter } from './limiter';
import { ITUNES_COUNTRY } from './config';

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

export async function searchItunes(term: string, limit = 10): Promise<ItunesResult[]> {
  return itunesLimiter.run(async () => {
    try {
      const url =
        `https://itunes.apple.com/search?term=${encodeURIComponent(term)}` +
        `&media=music&entity=song&limit=${limit}&country=${ITUNES_COUNTRY}`;
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) return [];
      // iTunes serves JSON as text/javascript; res.json() copes, but a rate-limit
      // page is HTML and will throw, so parsing is guarded.
      const body = (await res.json()) as { results?: ItunesResult[] };
      return body.results ?? [];
    } catch {
      return [];
    }
  });
}
