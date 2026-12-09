import { ARTIST_THRESHOLD, artistSimilarity, normalizeTitle } from './match';
import type { ClientAlbumTrack, ClientTrack } from './client-types';

/**
 * Pair each album track with the pool track it corresponds to, or null.
 *
 * Kept free of `server-only` so it is unit-testable. Titles compare through
 * `normalizeTitle`, so an album's "Song - Remastered 2011" still finds the
 * pool's "Song"; artists must clear the same threshold the resolver uses, so a
 * same-titled song by someone else is not offered as a guess.
 */
export function matchAlbumToPool(
  albumTracks: ClientAlbumTrack[],
  pool: ClientTrack[],
): (ClientTrack | null)[] {
  const byTitle = new Map<string, ClientTrack[]>();
  for (const t of pool) {
    const key = normalizeTitle(t.title);
    if (!key) continue;
    const bucket = byTitle.get(key);
    if (bucket) bucket.push(t);
    else byTitle.set(key, [t]);
  }

  return albumTracks.map((a) => {
    const key = normalizeTitle(a.title);
    if (!key) return null;
    const candidates = byTitle.get(key) ?? [];
    return candidates.find((c) => artistSimilarity(c.artist, a.artist) >= ARTIST_THRESHOLD) ?? null;
  });
}
