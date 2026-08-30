import { FULL_PREVIEW_MS, LADDER_MS, MAX_GUESSES } from './config';
import type { ClientRound } from './client-types';
import type { PoolTrack, RoundState } from './types';

/**
 * The one function that must not leak.
 *
 * `toView` is the ONLY place a `RoundState` becomes a response body. If you add
 * a round endpoint, project through this — do not serialise `RoundState`.
 *
 * Kept free of `server-only` on purpose, exactly like `isrc.ts` and `dedupe.ts`:
 * this is the most safety-critical function in the project and it must be
 * reachable from a unit test. `server-only` throws under plain Node, so a
 * projection living in `round.ts` could never be tested directly — see
 * `round-view.test.ts`. It imports no I/O and no secrets, so nothing is lost.
 */
export function toView(round: RoundState): ClientRound {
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
    // Projected field by field rather than passed through. `RoundGuess` also
    // carries `guessedKey`, which the client has no use for — and passing the
    // array straight through silently widened the wire past what
    // `client-types.ts` declares.
    guesses: round.guesses.map((g) => ({ outcome: g.outcome, label: g.label })),
    status: round.status,
    ...(finished ? { track: answer, fullMs: FULL_PREVIEW_MS } : {}),
  };
}
