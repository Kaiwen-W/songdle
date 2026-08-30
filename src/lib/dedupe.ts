import { POOL_CAP } from './config';
import { normalizeArtist, normalizeTitle } from './match';
import type { PoolTrack } from './types';

/**
 * Pure pool-shaping helpers. Kept free of `server-only` and of any I/O so both
 * the pool builder and the artist builder can use them, and so they can be
 * unit-tested directly.
 */

/**
 * Collapse remasters, deluxe reissues, live cuts, and radio edits down to one
 * representative per song (§8). Mandatory for Albums and Deep: without it a
 * long-running artist's discography is majority duplicates and the autocomplete
 * is unusable.
 *
 * Representative = highest popularity, tie-broken toward the earliest release.
 */
export function dedupeTracks(
  tracks: PoolTrack[],
  /**
   * `'artist-title'` (default) keeps same-titled songs by different artists
   * apart — correct across a multi-artist or playlist pool, where Gnarls
   * Barkley's "Crazy" and Aerosmith's "Crazy" are genuinely two songs.
   *
   * `'title'` groups on the title alone, for a pool scoped to ONE artist. A
   * discography reaches guest spots, tribute albums, and predecessor bands, so
   * the credited artist varies while the pool is still "this artist": Queen's
   * deep pool otherwise carries "Somebody To Love" twice (once credited to
   * George Michael, from the tribute concert) and "Doing All Right" twice (once
   * to Smile). Two identical titles in the autocomplete are unpickable.
   */
  keyBy: 'artist-title' | 'title' = 'artist-title',
): PoolTrack[] {
  const groups = new Map<string, PoolTrack>();

  for (const track of tracks) {
    const title = normalizeTitle(track.title);
    const key = keyBy === 'title' ? title : `${normalizeArtist(track.artist.split(',')[0])}|${title}`;
    const held = groups.get(key);
    if (!held) {
      groups.set(key, track);
      continue;
    }

    const byPopularity = (track.popularity ?? -1) - (held.popularity ?? -1);
    if (byPopularity > 0) {
      groups.set(key, track);
    } else if (byPopularity === 0 && (track.releaseDate ?? '9999') < (held.releaseDate ?? '9999')) {
      groups.set(key, track);
    }
  }

  return [...groups.values()];
}

/**
 * Trim to the cap by taking one track from each artist in turn (§8), so a
 * prolific artist can't crowd the others out of a multi-artist pool.
 */
export function capRoundRobin(byArtist: PoolTrack[][], cap = POOL_CAP): PoolTrack[] {
  const out: PoolTrack[] = [];
  // Tolerate holes and nullish entries. An incremental artist build writes
  // `byArtist[index]` at an arbitrary index, so a skipped step leaves a sparse
  // array — and `for…of` yields `undefined` for a hole rather than skipping it.
  const lists = byArtist.filter(Boolean);
  for (let i = 0; out.length < cap; i++) {
    let placedAny = false;
    for (const list of lists) {
      if (i >= list.length) continue;
      out.push(list[i]);
      placedAny = true;
      if (out.length >= cap) break;
    }
    if (!placedAny) break;
  }
  return out;
}
