import 'server-only';
import { randomUUID } from 'node:crypto';
import { kv } from './kv';
import { LADDER_MS, MAX_GUESSES, MAX_RESOLVE_ATTEMPTS, PREFETCH_COUNT, TTL } from './config';
import { AppError } from './errors';
import { getDailySnapshot, getPool } from './pool';
import { resolveAudio } from './resolve';
import { toView } from './round-view';
import { seedFrom, seededPermutation, utcDateStamp } from './seed';
import type { ClientRound } from './client-types';
import type { GameMode, Pool, PoolTrack, RoundState } from './types';
import { trackKey } from './types';

/**
 * Server-authoritative rounds (§6). The client never holds the answer and never
 * decides correctness.
 */

const roundRedisKey = (id: string) => `round:${id}`;

/**
 * Re-exported so callers keep importing the projection from the round module.
 * It lives in `round-view.ts` because this file is `server-only` and the no-leak
 * guarantee has to be unit-testable.
 */
export { toView };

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
 *
 * KNOWN: this is a read-modify-write with no CAS. Two moves submitted in
 * parallel on the same round both read stage N and both write N+1, so the later
 * write wins and one move is silently dropped. That can only ever cost the
 * player a guess, never grant one, which is why it is tolerated rather than
 * locked — but if this ever needs to be airtight, store a monotonic `version`
 * on `RoundState` and write it compare-and-set.
 */
export async function applyMove(
  roundId: string,
  move: { type: 'guess'; trackKey: string; label?: string } | { type: 'skip' },
): Promise<ClientRound> {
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
