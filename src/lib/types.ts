/** Shared domain types. Nothing here is client-only or server-only. */

/**
 * Which catalogue a track id belongs to. Cache keys are namespaced by this
 * because Spotify and Deezer ids are both bare alphanumerics and will collide
 * if keyed on the raw id (§4).
 */
export type Source = 'sp' | 'dz';

/**
 * A track as it exists in a pool: metadata only, no audio. This is the shape
 * that goes to the client for the autocomplete, so it must never carry
 * anything that identifies the answer's audio.
 */
export interface PoolTrack {
  source: Source;
  /** Catalogue-native id, un-namespaced. Namespace with {@link trackKey}. */
  id: string;
  title: string;
  artist: string;
  album?: string;
  /** Cover art URL, smallest usable size. */
  art?: string;
  durationMs: number;
  /** Present for Spotify tracks; absent means tier 1 is unavailable. */
  isrc?: string;
  /** Deezer-native pools arrive with the audio identity already known. */
  deezerId?: number;
  /**
   * Embed-sourced Spotify pools arrive with an unsigned `p.scdn.co` preview.
   * Server-side only — {@link import('./client-types').ClientTrack} drops it,
   * because shipping it would hand the client the answer's audio.
   */
  previewUrl?: string;
  /** Spotify popularity 0-100, used to pick a representative when deduping. */
  popularity?: number;
  /** ISO date, tie-breaks dedup toward the earliest release. */
  releaseDate?: string;
}

/** Stable, source-namespaced key for a track. */
export function trackKey(t: Pick<PoolTrack, 'source' | 'id'>): string {
  return `${t.source}:${t.id}`;
}

/**
 * The outcome of {@link import('./resolve').resolveAudio}, cached ~30 days.
 *
 * IMPORTANT: this stores an audio *identity*, never a Deezer preview URL.
 * Deezer signs preview URLs with a 15-minute expiry (verified in
 * scripts/smoke.ts, assertion 4b) and serves 403 once stale, so a cached URL
 * is dead long before the cache entry is. The URL is minted at stream time
 * instead. iTunes and Spotify embed URLs are unsigned and stable, so those are
 * stored directly — that asymmetry is deliberate, not an oversight.
 */
export type AudioIdentity =
  | { tier: 0; provider: 'spotify'; url: string }
  | { tier: 1 | 2; provider: 'deezer'; deezerId: number }
  | { tier: 3; provider: 'itunes'; url: string }
  | { tier: 4; provider: 'none' };

export type Tier = AudioIdentity['tier'];

/** How a pool was built. Stored so an evicted pool can be rebuilt (§4). */
export type PoolDescriptor =
  | { kind: 'spotify-playlist'; playlistId: string }
  | { kind: 'deezer-playlist'; playlistId: string }
  | { kind: 'artists'; source: Source; artistIds: string[]; depth: ArtistDepth };

export type ArtistDepth = 'hits' | 'albums' | 'deep';

export interface Pool {
  id: string;
  descriptor: PoolDescriptor;
  /** Display name, e.g. the playlist title or a joined artist list. */
  name: string;
  art?: string;
  tracks: PoolTrack[];
  /**
   * True when the CAP cut the list short (§3a.5) — not when tracks were dropped
   * for having no preview. Those two produce different explanations to the
   * player, so they are counted separately; see {@link Pool.unplayable}.
   */
  trimmed: boolean;
  /** Tracks the source listed but which carry no preview, so cannot be played. */
  unplayable?: number;
  /** Total tracks the source actually contains, before the cap. */
  sourceTotal: number;
}

export type GameMode = 'endless' | 'set' | 'daily';

/** One entry per consumed guess slot. */
export type GuessOutcome = 'wrong' | 'skip' | 'correct';

export interface RoundGuess {
  outcome: GuessOutcome;
  /** Namespaced track key of what was guessed; absent for a skip. */
  guessedKey?: string;
  /** Denormalised for rendering the slot stack without a pool lookup. */
  label?: string;
}

export type RoundStatus = 'in-progress' | 'won' | 'lost';

/**
 * Server-side round state (§6). Redis key `round:{uuid}`, TTL 2h.
 * The client never receives `answerKey` or `audio` while in progress.
 */
export interface RoundState {
  id: string;
  poolId: string;
  /** Kept so a round can rebuild an evicted pool rather than 500 (§4). */
  descriptor: PoolDescriptor;
  mode: GameMode;
  answerKey: string;
  answer: PoolTrack;
  audio: AudioIdentity;
  /** Index into the reveal ladder; equals the number of consumed slots. */
  stage: number;
  guesses: RoundGuess[];
  status: RoundStatus;
  createdAt: number;
}
