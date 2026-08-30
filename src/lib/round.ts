import 'server-only';
import { randomUUID } from 'node:crypto';
import { kv } from './kv';
import { LADDER_MS, MAX_GUESSES, MAX_RESOLVE_ATTEMPTS, PREFETCH_COUNT, TTL } from './config';
import { AppError } from './errors';
import { getDailySnapshot, getPool } from './pool';
import { resolveAudio } from './resolve';
import { seedFrom, seededPermutation, utcDateStamp } from './seed';
import type { GameMode, Pool, PoolTrack, RoundState } from './types';
import { trackKey } from './types';

/**
 * Server-authoritative rounds (§6). The client never holds the answer and never
 * decides correctness.
 */

const roundRedisKey = (id: string) => `round:${id}`;

/** What the client is allowed to see mid-round. */
export interface RoundView {
  roundId: string;
  poolId: string;
  mode: GameMode;
  stage: number;
  /** Cumulative ms of audio unlocked at the current stage. */
  unlockedMs: number;
  maxGuesses: number;
  guesses: RoundState['guesses'];
  status: RoundState['status'];
  /** Present only once the round is won or lost. */
  track?: PoolTrack;
  /** Full preview length, so the reveal screen can play it all. */
  fullMs?: number;
}

/**
 * Project round state down to what the client may see. This is the only place
 * a round becomes a response body — the answer must never leak past it.
 */
export function toView(round: RoundState): RoundView {
  const finished = round.status !== 'in-progress';
  // Spotify embed pools carry a directly playable CDN URL on the track itself.
  // The reveal is not a spoiler, but keeping "no origin URL ever reaches the
  // client" unconditional is a simpler guarantee than one with an exception.
  const answer: PoolTrack = { ...round.answer };
  delete answer.previewUrl;
  return {
    roundId: round.id,
    poolId: round.poolId,
    mode: round.mode,
    stage: round.stage,
    unlockedMs: LADDER_MS[Math.min(round.stage, LADDER_MS.length - 1)],
    maxGuesses: MAX_GUESSES,
    guesses: round.guesses,
    status: round.status,
    ...(finished ? { track: answer, fullMs: 30_000 } : {}),
  };
}

// ------------------------------------------------------------------ selection

/**
 * Walk a seeded permutation of the pool and take the first track that resolves
 * to playable audio (§4).
 *
 * This must stay an ordered walk rather than a random-retry loop. In daily mode
 * the seed is fixed, so if the first pick is unplayable, a retry loop would let
 * two players with different cache states fall through to *different* songs and
 * the shared puzzle would silently stop being shared. Walking a permutation in
 * order converges on the same answer for everyone.
 *
 * The attempt budget counts candidates *walked*, not network calls made, so a
 * warm cache and a cold cache traverse the same prefix.
 */
async function pickAnswer(
  tracks: PoolTrack[],
  seed: number,
  excludeKeys: Set<string>,
): Promise<{ track: PoolTrack; audio: Awaited<ReturnType<typeof resolveAudio>>; upcoming: PoolTrack[] }> {
  const order = seededPermutation(tracks.length, seed);

  // Recently-played exclusion is a filter over the walk, not a reshuffle, so it
  // cannot alter the order the remaining candidates are visited in.
  const candidates = order.map((i) => tracks[i]).filter((t) => !excludeKeys.has(trackKey(t)));
  const pool = candidates.length ? candidates : order.map((i) => tracks[i]);

  for (let attempt = 0; attempt < Math.min(MAX_RESOLVE_ATTEMPTS, pool.length); attempt++) {
    const candidate = pool[attempt];
    const audio = await resolveAudio(candidate);
    if (audio.tier !== 4) {
      return { track: candidate, audio, upcoming: pool.slice(attempt + 1, attempt + 1 + PREFETCH_COUNT) };
    }
  }

  throw new AppError('no-playable-tracks', `no playable track in ${MAX_RESOLVE_ATTEMPTS} attempts`, 422);
}

/**
 * Warm the cache for the next few candidates so round two starts instantly (§4).
 * Deliberately not awaited: a slow prefetch must never delay the round that is
 * already playable.
 */
function prefetch(upcoming: PoolTrack[]) {
  for (const t of upcoming) {
    resolveAudio(t).catch(() => {
      /* best-effort warmth; failures are re-resolved on demand */
    });
  }
}

// ------------------------------------------------------------------- lifecycle

export async function createRound(opts: {
  poolId: string;
  mode: GameMode;
  descriptor?: Pool['descriptor'];
  /** Namespaced keys of recent answers. Ignored in daily mode (§4). */
  recentKeys?: string[];
}): Promise<{ round: RoundState; pool: Pool }> {
  const pool = await getPool(opts.poolId, opts.descriptor);

  let tracks = pool.tracks;
  let seed: number;
  let excludeKeys = new Set<string>();

  if (opts.mode === 'daily') {
    // Frozen snapshot + fixed seed: everyone on this pool today gets one answer.
    // Recently-played exclusion is deliberately NOT applied — it would make the
    // answer depend on the individual player's history (§4).
    const stamp = utcDateStamp();
    tracks = await getDailySnapshot(pool, stamp);
    seed = seedFrom(`${stamp}:${pool.id}`);
  } else {
    seed = seedFrom(randomUUID());
    excludeKeys = new Set(opts.recentKeys ?? []);
  }

  const { track, audio, upcoming } = await pickAnswer(tracks, seed, excludeKeys);
  prefetch(upcoming);

  const round: RoundState = {
    id: randomUUID(),
    poolId: pool.id,
    descriptor: pool.descriptor,
    mode: opts.mode,
    answerKey: trackKey(track),
    answer: track,
    audio,
    // Preview mode always starts at the top of the 30s clip. Note that the clip
    // itself often begins partway into the song (§4) — so this is the start of
    // the fragment, not of the song.
    offsetMs: 0,
    stage: 0,
    guesses: [],
    status: 'in-progress',
    createdAt: Date.now(),
  };

  await kv().set(roundRedisKey(round.id), round, TTL.round);
  return { round, pool };
}

export async function loadRound(roundId: string): Promise<RoundState> {
  const round = await kv().get<RoundState>(roundRedisKey(roundId));
  if (!round) throw new AppError('round-not-found', `round ${roundId} missing or expired`, 404);
  return round;
}

async function save(round: RoundState) {
  await kv().set(roundRedisKey(round.id), round, TTL.round);
}

/**
 * Apply a guess or a skip. Correctness is decided here and nowhere else — a
 * client-side check could simply be patched out in the console (§6).
 */
export async function applyMove(
  roundId: string,
  move: { type: 'guess'; trackKey: string; label?: string } | { type: 'skip' },
): Promise<RoundView> {
  const round = await loadRound(roundId);
  if (round.status !== 'in-progress') throw new AppError('round-over', `round ${roundId} already ${round.status}`, 409);

  if (move.type === 'guess' && move.trackKey === round.answerKey) {
    round.guesses.push({ outcome: 'correct', guessedKey: move.trackKey, label: move.label });
    round.status = 'won';
    // Stage advances so the reveal bar fills completely on a win.
    round.stage = Math.min(round.stage + 1, LADDER_MS.length - 1);
    await save(round);
    return toView(round);
  }

  round.guesses.push(
    move.type === 'skip'
      ? { outcome: 'skip' }
      : { outcome: 'wrong', guessedKey: move.trackKey, label: move.label },
  );

  // A wrong guess or a skip each consume one slot and advance the ladder (§7).
  if (round.guesses.length >= MAX_GUESSES) {
    round.status = 'lost';
    round.stage = LADDER_MS.length - 1;
  } else {
    round.stage = round.guesses.length;
  }

  await save(round);
  return toView(round);
}
