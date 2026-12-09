/**
 * Shared game constants.
 *
 * This file is imported by client components, so everything here is bundled
 * into the browser. Values derived from `process.env` live in `config.server.ts`
 * behind `server-only`, so the client/server split is enforced by the build
 * rather than by reading carefully.
 */

/** Cumulative unlocked audio per stage, in ms (§7). Single source of truth. */
export const LADDER_MS = [100, 300, 1000, 2500, 6000, 15000] as const;

/** Six guess slots (§7) — derived, so the two can never drift apart. */
export const MAX_GUESSES = LADDER_MS.length;

/**
 * Songs in a "set of 5". Lives here rather than in the play screen because the
 * store needs it too: set progress has to be cleared when a new set starts, and
 * a second copy of this number is how that check silently stops matching.
 */
export const SET_LENGTH = 5;

/**
 * Full preview length. Deezer, iTunes, and Spotify embed previews are all ~30s.
 * Single source of truth for the reveal screen's sweep and `toView`'s `fullMs`.
 */
export const FULL_PREVIEW_MS = 30_000;

/** §3a.5 and §8: applies to playlist and artist pools alike. */
export const POOL_CAP = 500;

/** Upper bound on artists in one pool. Enforced on the server, not just the picker. */
export const MAX_ARTISTS = 10;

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

/**
 * Upstream request budget.
 *
 * Every limiter holds a concurrency slot for the whole duration of its task, so
 * one hung request costs a slot process-wide for the life of the warm instance.
 * A timeout is what stops that from being unbounded.
 */
export const UPSTREAM_TIMEOUT_MS = 8_000;

/** The audio proxy streams a ~480KB file, so it needs a longer budget. */
export const AUDIO_TIMEOUT_MS = 20_000;

export const TTL = {
  /** Resolution verdicts, positive and negative alike (§4). */
  audio: 60 * 60 * 24 * 30,
  /** Pools, refreshed on read (§4). */
  pool: 60 * 60 * 24 * 7,
  /**
   * In-progress incremental artist builds. Deliberately far shorter than
   * `pool` — a partial build is scaffolding, not a pool, and an abandoned one
   * should not linger for a week.
   */
  build: 60 * 30,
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
