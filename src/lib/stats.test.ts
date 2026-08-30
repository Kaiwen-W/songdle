import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_GUESSES } from './config';

/**
 * `recordResult` once mutated the cached object in place. Under
 * `useSyncExternalStore` the snapshot is compared by reference, so the stats
 * screen simply never re-rendered — a bug with no error and no visible cause.
 * The reference-identity assertion below is the one that pins it.
 */

function stubStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
    // subscribeStats registers a cross-tab `storage` listener.
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  return store;
}

/** Fresh module instance per test — `cached` and `listeners` are module state. */
async function freshStats() {
  vi.resetModules();
  stubStorage();
  return import('./stats');
}

beforeEach(() => {
  vi.unstubAllGlobals();
});

describe('recordResult', () => {
  it('returns a NEW object rather than mutating the cached snapshot', async () => {
    const { loadStats, recordResult } = await freshStats();
    const before = loadStats();
    const after = recordResult(true, 3);
    expect(after).not.toBe(before);
    expect(before.played).toBe(0);
    expect(after.played).toBe(1);
  });

  it('gives a new distribution array too, not the same one mutated', async () => {
    const { loadStats, recordResult } = await freshStats();
    const before = loadStats();
    const after = recordResult(true, 1);
    expect(after.distribution).not.toBe(before.distribution);
    expect(before.distribution[0]).toBe(0);
    expect(after.distribution[0]).toBe(1);
  });

  it('counts a win into the right slot, 1-based', async () => {
    const { recordResult } = await freshStats();
    const s = recordResult(true, 4);
    expect(s.distribution[3]).toBe(1);
    expect(s.won).toBe(1);
  });

  it('clamps an out-of-range slot instead of writing past the array', async () => {
    const { recordResult } = await freshStats();
    expect(recordResult(true, 99).distribution[MAX_GUESSES - 1]).toBe(1);
    const zero = await freshStats();
    expect(zero.recordResult(true, 0).distribution[0]).toBe(1);
  });

  it('does not touch the distribution on a loss', async () => {
    const { recordResult } = await freshStats();
    const s = recordResult(false, 6);
    expect(s.played).toBe(1);
    expect(s.won).toBe(0);
    expect(s.distribution.every((n) => n === 0)).toBe(true);
  });

  it('tracks the streak and its high-water mark', async () => {
    const { recordResult } = await freshStats();
    recordResult(true, 1);
    const two = recordResult(true, 1);
    expect(two.currentStreak).toBe(2);
    expect(two.maxStreak).toBe(2);

    const broken = recordResult(false, 6);
    expect(broken.currentStreak).toBe(0);
    // The best run survives a loss.
    expect(broken.maxStreak).toBe(2);
  });

  it('notifies subscribers so the stats screen re-reads', async () => {
    const { recordResult, subscribeStats } = await freshStats();
    const seen = vi.fn();
    const unsubscribe = subscribeStats(seen);
    recordResult(true, 2);
    expect(seen).toHaveBeenCalledTimes(1);
    unsubscribe();
    recordResult(true, 2);
    expect(seen).toHaveBeenCalledTimes(1);
  });
});

describe('loadStats', () => {
  it('reads back what was written', async () => {
    const { loadStats, recordResult } = await freshStats();
    recordResult(true, 2);
    expect(loadStats().played).toBe(1);
  });

  it('repairs a distribution stored under a different ladder length', async () => {
    const store = stubStorage();
    store.set('songdle:stats:v1', JSON.stringify({ played: 4, won: 2, distribution: [1, 1] }));
    vi.resetModules();
    const { loadStats } = await import('./stats');

    const s = loadStats();
    expect(s.distribution).toHaveLength(MAX_GUESSES);
    expect(s.distribution.slice(0, 2)).toEqual([1, 1]);
    expect(s.played).toBe(4);
  });

  it('falls back to empty stats on corrupt JSON', async () => {
    const store = stubStorage();
    store.set('songdle:stats:v1', '{not json');
    vi.resetModules();
    const { loadStats } = await import('./stats');
    expect(loadStats().played).toBe(0);
  });
});

describe('winRate', () => {
  it('is 0 with no games rather than NaN', async () => {
    const { loadStats, winRate } = await freshStats();
    expect(winRate(loadStats())).toBe(0);
  });

  it('rounds to a whole percent', async () => {
    const { recordResult, winRate } = await freshStats();
    recordResult(true, 1);
    recordResult(false, 6);
    recordResult(true, 1);
    expect(winRate(recordResult(false, 6))).toBe(50);
  });
});
