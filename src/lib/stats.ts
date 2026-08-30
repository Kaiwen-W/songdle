'use client';

import { MAX_GUESSES } from './config';

/**
 * Player stats in localStorage (§2 — no database for v1).
 *
 * Deliberately not keyed by pool: these are lifetime numbers across every
 * playlist, which is what makes the streak meaningful.
 */

const KEY = 'songdle:stats:v1';

export interface Stats {
  played: number;
  won: number;
  currentStreak: number;
  maxStreak: number;
  /** Index 0 = won on the first slot; length MAX_GUESSES. */
  distribution: number[];
}

const empty = (): Stats => ({
  played: 0,
  won: 0,
  currentStreak: 0,
  maxStreak: 0,
  distribution: Array.from({ length: MAX_GUESSES }, () => 0),
});

function read(): Stats {
  if (typeof window === 'undefined') return empty();
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return empty();
    const parsed = JSON.parse(raw) as Partial<Stats>;
    const base = empty();
    return {
      ...base,
      ...parsed,
      // Guard against a stored distribution from an older ladder length.
      distribution: Array.from({ length: MAX_GUESSES }, (_, i) => parsed.distribution?.[i] ?? 0),
    };
  } catch {
    return empty();
  }
}

/**
 * Snapshot cache + subscription, so the stats screen can read this client-only
 * value through `useSyncExternalStore`. The snapshot must be referentially
 * stable between writes or React will re-render forever.
 */
let cached: Stats | null = null;
const listeners = new Set<() => void>();
const SERVER_SNAPSHOT = empty();

export function loadStats(): Stats {
  if (typeof window === 'undefined') return SERVER_SNAPSHOT;
  if (!cached) cached = read();
  return cached;
}

/**
 * Adopt writes from another tab. Dropping the cache rather than parsing here
 * keeps `loadStats` the single reader, and the new object identity is what
 * makes `useSyncExternalStore` re-render.
 */
function onStorage(e: StorageEvent) {
  if (e.key !== null && e.key !== KEY) return;
  cached = null;
  listeners.forEach((l) => l());
}

export function subscribeStats(cb: () => void): () => void {
  if (!listeners.size && typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
  }
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
    if (!listeners.size && typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
    }
  };
}

export const loadStatsServer = () => SERVER_SNAPSHOT;

function save(stats: Stats) {
  cached = stats;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(stats));
  } catch {
    /* private browsing or a full quota — stats are not worth failing a round over */
  }
  listeners.forEach((l) => l());
}

/**
 * Record a finished round. `slotsUsed` is 1-based on a win.
 *
 * Returns a NEW object rather than mutating the cached one — the external-store
 * snapshot is compared by reference, so an in-place update would never reach
 * the stats screen.
 */
export function recordResult(won: boolean, slotsUsed: number): Stats {
  const prev = loadStats();
  const distribution = [...prev.distribution];
  const currentStreak = won ? prev.currentStreak + 1 : 0;

  if (won) {
    const idx = Math.min(Math.max(slotsUsed - 1, 0), MAX_GUESSES - 1);
    distribution[idx] += 1;
  }

  const next: Stats = {
    played: prev.played + 1,
    won: prev.won + (won ? 1 : 0),
    currentStreak,
    maxStreak: Math.max(prev.maxStreak, currentStreak),
    distribution,
  };

  save(next);
  return next;
}

export function resetStats(): Stats {
  const fresh = empty();
  save(fresh);
  return fresh;
}

export const winRate = (s: Stats) => (s.played ? Math.round((s.won / s.played) * 100) : 0);
