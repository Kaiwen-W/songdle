import type { Source } from './types';

/**
 * Outbound link to a track on the catalogue it came from.
 *
 * The reveal screen names a song and then offers no way to go hear it, which is
 * the one thing a player who just lost actually wants. Nothing new has to cross
 * the wire for this: `round.track` is a full `PoolTrack` once the round is over,
 * so `source` and `id` are already in hand.
 */
export function trackUrl(source: Source, id: string): string {
  return source === 'sp'
    ? `https://open.spotify.com/track/${id}`
    : `https://www.deezer.com/track/${id}`;
}

/** Where a link goes, for the label. */
export const sourceName = (source: Source) => (source === 'sp' ? 'SPOTIFY' : 'DEEZER');
