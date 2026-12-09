/**
 * The shapes that cross the wire to the browser. Kept separate from
 * `types.ts` so it is obvious at a glance what the client is allowed to know.
 */

import type { GameMode, PoolDescriptor, PoolTrack } from './types';

/**
 * A pool entry as the autocomplete sees it.
 *
 * The whole candidate list does go to the client — the autocomplete needs it —
 * but that is the entire playlist, not the answer (§6). Audio identities and
 * ISRCs are stripped: they are not needed for matching text and there is no
 * reason to ship them.
 */
export interface ClientTrack {
  /** Namespaced key, `sp:xxx` or `dz:123`. The only id the client sends back. */
  key: string;
  title: string;
  artist: string;
}

export interface ClientPool {
  poolId: string;
  descriptor: PoolDescriptor;
  name: string;
  art?: string;
  tracks: ClientTrack[];
  trimmed: boolean;
  sourceTotal: number;
  /** Set when the pool is small enough that repeats will be obvious (§8). */
  warning?: string;
}

export interface ClientRound {
  roundId: string;
  poolId: string;
  mode: GameMode;
  stage: number;
  unlockedMs: number;
  maxGuesses: number;
  guesses: { outcome: 'wrong' | 'skip' | 'correct'; label?: string }[];
  status: 'in-progress' | 'won' | 'lost';
  /** Only present once the round is over. */
  track?: PoolTrack;
  fullMs?: number;
}

/** An album search hit for the in-round album lookup. */
export interface ClientAlbum {
  id: string;
  title: string;
  artist: string;
  art?: string;
  trackCount?: number;
}

/** One entry of an album's tracklist. Read-only reference, never playable. */
export interface ClientAlbumTrack {
  title: string;
  artist: string;
  durationMs: number;
  position: number;
}

export interface ApiError {
  error: string;
  title: string;
  detail: string;
}
