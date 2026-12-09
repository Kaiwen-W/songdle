import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyRecord } from './daily';

/**
 * The already-played guard is what stops a daily being replayed once the answer
 * is known, and stops each replay inflating played, won, and the streak. It is
 * client-only state, so these run against a localStorage stub — the module
 * caches at import scope, hence the fresh import per test.
 */

function stubStorage(seed: Record<string, string> = {}) {
  const store = new Map(Object.entries(seed));
  const localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  vi.stubGlobal('window', { localStorage, addEventListener() {}, removeEventListener() {} });
  return store;
}

const load = () => import('./daily');

const record = (over: Partial<DailyRecord> = {}): DailyRecord => ({
  stamp: '2026-08-30',
  poolName: 'All Out 80s',
  won: true,
  outcomes: ['wrong', 'correct'],
  ...over,
});

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.useRealTimers();
});

/**
 * Pin the clock. `vi.setSystemTime` is a no-op without fake timers, which would
 * leave the pruning tests silently passing off the real date — and failing a few
 * days from now when "ten days ago" stops being ten days ago.
 */
function freeze(iso: string) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(iso));
}

describe('dailyKey', () => {
  it('namespaces by pool and day, so two playlists do not share a verdict', async () => {
    stubStorage();
    const { dailyKey } = await load();
    expect(dailyKey('poolA', '2026-08-30')).not.toBe(dailyKey('poolB', '2026-08-30'));
    expect(dailyKey('poolA', '2026-08-30')).not.toBe(dailyKey('poolA', '2026-08-31'));
  });
});

describe('getDailyRecord', () => {
  it('is undefined before anything is played', async () => {
    stubStorage();
    const { getDailyRecord } = await load();
    expect(getDailyRecord('poolA', '2026-08-30')).toBeUndefined();
  });

  it('reads back what was recorded', async () => {
    stubStorage();
    const { getDailyRecord, recordDaily } = await load();
    recordDaily('poolA', record());
    expect(getDailyRecord('poolA', '2026-08-30')?.poolName).toBe('All Out 80s');
  });

  it('does not leak across pools or days', async () => {
    stubStorage();
    const { getDailyRecord, recordDaily } = await load();
    recordDaily('poolA', record());
    expect(getDailyRecord('poolB', '2026-08-30')).toBeUndefined();
    expect(getDailyRecord('poolA', '2026-08-31')).toBeUndefined();
  });

  it('survives corrupt stored JSON rather than throwing', async () => {
    stubStorage({ 'songdle:daily:v1': 'not json' });
    const { getDailyRecord } = await load();
    expect(getDailyRecord('poolA', '2026-08-30')).toBeUndefined();
  });
});

describe('recordDaily', () => {
  it('prunes records older than the daily snapshot TTL', async () => {
    stubStorage();
    freeze('2026-08-30T12:00:00Z');

    const { getDailyRecord, recordDaily } = await load();
    recordDaily('poolA', record({ stamp: '2026-08-20' }));
    recordDaily('poolA', record({ stamp: '2026-08-30' }));

    // The stale entry is dropped; the current one stays.
    expect(getDailyRecord('poolA', '2026-08-20')).toBeUndefined();
    expect(getDailyRecord('poolA', '2026-08-30')).toBeDefined();
  });

  it('keeps records inside the retention window', async () => {
    stubStorage();
    freeze('2026-08-30T12:00:00Z');

    const { getDailyRecord, recordDaily } = await load();
    recordDaily('poolA', record({ stamp: '2026-08-29' }));
    recordDaily('poolB', record({ stamp: '2026-08-30' }));

    expect(getDailyRecord('poolA', '2026-08-29')).toBeDefined();
    expect(getDailyRecord('poolB', '2026-08-30')).toBeDefined();
  });

  it('notifies subscribers so an open stats screen updates', async () => {
    stubStorage();
    const { recordDaily, subscribeDaily } = await load();
    const seen = vi.fn();
    subscribeDaily(seen);
    recordDaily('poolA', record());
    expect(seen).toHaveBeenCalled();
  });

  it('returns a new snapshot identity, or useSyncExternalStore never re-renders', async () => {
    stubStorage();
    const { loadDaily, recordDaily } = await load();
    const before = loadDaily();
    recordDaily('poolA', record());
    expect(loadDaily()).not.toBe(before);
  });
});
