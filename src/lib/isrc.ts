/**
 * ISRCs are sometimes formatted `US-QX9-13-00105`, but Deezer's
 * `/track/isrc:` endpoint expects `USQX91300105` and returns a "no data"
 * envelope for the hyphenated form.
 *
 * Normalising is the difference between tier 1 working and silently falling
 * through to fuzzy matching — a failure that surfaces nowhere (§4).
 *
 * Kept free of `server-only` so tests and scripts can import it directly.
 */
export function normalizeIsrc(raw: string): string {
  return raw.toUpperCase().replace(/[\s-]/g, '');
}
