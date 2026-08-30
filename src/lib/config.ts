/** Central config. Server-only values must never be imported into a client component. */

/** Cumulative unlocked audio per stage, in ms (§7). Single source of truth. */
export const LADDER_MS = [100, 300, 1000, 2500, 6000, 15000] as const;

/** Six guess slots (§7) — derived, so the two can never drift apart. */
export const MAX_GUESSES = LADDER_MS.length;

/** §3a.5 and §8: applies to playlist and artist pools alike. */
export const POOL_CAP = 500;

/**
 * Spotify playlists come in through the embed page, whose payload stops at 100
 * tracks. `offset` and `limit` are accepted and ignored, so there is no way to
 * page past it — this is a property of the source, not a policy choice.
 */
export const SPOTIFY_EMBED_CAP = 100;

/** Below this the game degrades badly — repeats become obvious (§8). */
export const SMALL_POOL_WARNING = 15;

/** Candidates tried before a round gives up and surfaces an error (§4). */
export const MAX_RESOLVE_ATTEMPTS = 8;

/** Upcoming candidates resolved in the background so round two is instant (§4). */
export const PREFETCH_COUNT = 3;

export const TTL = {
  /** Resolution verdicts, positive and negative alike (§4). */
  audio: 60 * 60 * 24 * 30,
  /** Pools, refreshed on read (§4). */
  pool: 60 * 60 * 24 * 7,
  /** Round state (§6). */
  round: 60 * 60 * 2,
  /** Frozen daily snapshots — long enough that a day's puzzle can't shift. */
  daily: 60 * 60 * 24 * 3,
  /** Spotify token: refresh at 3300s of a 3600s lifetime (§3a). */
  spotifyToken: 3300,
  /**
   * Minted Deezer preview URLs. Deezer signs them for 15 minutes; 10 leaves
   * slack for a slow stream to finish reading.
   */
  previewUrl: 60 * 10,
} as const;

export const SPOTIFY_MARKET = process.env.SPOTIFY_MARKET || 'GB';
export const ITUNES_COUNTRY = process.env.ITUNES_COUNTRY || 'GB';

/**
 * Derived from a fixed constant, never from the incoming request URL — a
 * mismatch between the browsed host and the registered URI produces a failure
 * that looks like bad credentials (§5).
 */
export const SPOTIFY_REDIRECT_URI =
  process.env.SPOTIFY_REDIRECT_URI || 'http://127.0.0.1:3000/api/auth/callback';
