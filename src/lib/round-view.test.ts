import { describe, expect, it } from 'vitest';
import { toView } from './round-view';
import { FULL_PREVIEW_MS, LADDER_MS, MAX_GUESSES } from './config';
import type { RoundState } from './types';

/**
 * The anti-spoiler guarantee (§6), as an executable assertion.
 *
 * `toView` is the only place a `RoundState` becomes a response body. If it ever
 * starts passing the answer through, no type error and no runtime failure would
 * say so — a player would just be able to read the song title out of the
 * Network tab. That is what these tests exist to catch.
 */

const state = (over: Partial<RoundState> = {}): RoundState => ({
  id: 'round-1',
  poolId: 'pool-1',
  descriptor: { kind: 'deezer-playlist', playlistId: '123' },
  mode: 'daily',
  answerKey: 'dz:456',
  answer: {
    source: 'dz',
    id: '456',
    title: 'Instant Crush',
    artist: 'Daft Punk',
    album: 'Random Access Memories',
    durationMs: 337_000,
    isrc: 'USQX91300105',
    deezerId: 456,
    previewUrl: 'https://cdn.example/secret.mp3',
  },
  audio: { tier: 1, provider: 'deezer', deezerId: 456 },
  stage: 0,
  guesses: [],
  status: 'in-progress',
  createdAt: 0,
  ...over,
});

describe('toView — while the round is in progress', () => {
  it('carries no answer, answerKey, or audio identity', () => {
    // Read as a bare record: the point is that these keys are absent at
    // runtime, which the declared type cannot express.
    const view = toView(state()) as unknown as Record<string, unknown>;
    expect(view.track).toBeUndefined();
    expect(view.answer).toBeUndefined();
    expect(view.answerKey).toBeUndefined();
    expect(view.audio).toBeUndefined();
  });

  it('leaks nothing identifying anywhere in the serialised body', () => {
    // Belt and braces against a future field carrying the answer along in a
    // shape the property checks above would not notice.
    const json = JSON.stringify(toView(state()));
    expect(json).not.toContain('Instant Crush');
    expect(json).not.toContain('Daft Punk');
    expect(json).not.toContain('USQX91300105');
    expect(json).not.toContain('secret.mp3');
    expect(json).not.toContain('dz:456');
  });

  it('does not echo guessedKey back to the client', () => {
    // client-types.ts declares guesses as { outcome, label } — the wire must
    // match what that file says the client is allowed to know.
    const view = toView(
      state({
        guesses: [{ outcome: 'wrong', guessedKey: 'dz:999', label: 'Something — Else' }],
        stage: 1,
      }),
    );
    expect(view.guesses).toEqual([{ outcome: 'wrong', label: 'Something — Else' }]);
    expect(JSON.stringify(view)).not.toContain('guessedKey');
  });

  it('reports the ladder position for the current stage', () => {
    expect(toView(state({ stage: 0 })).unlockedMs).toBe(LADDER_MS[0]);
    expect(toView(state({ stage: 3 })).unlockedMs).toBe(LADDER_MS[3]);
    expect(toView(state({ stage: MAX_GUESSES })).unlockedMs).toBe(LADDER_MS[LADDER_MS.length - 1]);
  });
});

describe('toView — once the round is over', () => {
  it.each(['won', 'lost'] as const)('reveals the track on %s', (status) => {
    const view = toView(state({ status, stage: 5 }));
    expect(view.track?.title).toBe('Instant Crush');
    expect(view.fullMs).toBe(FULL_PREVIEW_MS);
  });

  it('still strips previewUrl from the revealed track', () => {
    // The reveal is not a spoiler, but "no origin CDN URL ever reaches the
    // client" is a simpler guarantee to hold than one with an exception.
    const view = toView(state({ status: 'won', stage: 5 }));
    expect(view.track?.previewUrl).toBeUndefined();
    expect(JSON.stringify(view)).not.toContain('secret.mp3');
  });

  it('does not mutate the round it was given', () => {
    const round = state({ status: 'won' });
    toView(round);
    expect(round.answer.previewUrl).toBe('https://cdn.example/secret.mp3');
  });
});
