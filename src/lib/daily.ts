'use client';

import { utcDateStamp } from './date';
import type { GuessOutcome } from './types';

/**
 * "Already played today's daily" records, in localStorage.
 *
 * Daily mode seeds one answer per pool per UTC day, but `POST /api/round` mints
 * a fresh round every time it is called — so without this the answer could be
 * replayed once known, and every replay called `recordResult`, inflating played,
 * won, and the streak. The server cannot enforce this: there are no accounts, so
 * it has no idea who is asking.
 *
 * Structured exactly like `prefs.ts` and `stats.ts` — cached snapshot, listener
 * set, `storage` adoption across tabs — because the stats screen and the play
 * screen read this through `useSyncExternalStore`, which compares snapshots by
 * reference.
 */

const KEY = 'songdle:daily:v1';

/** Enough to re-render the result screen and rebuild the share text. */
export interface DailyRecord {
  stamp: string;
  poolName: string;
  won: boolean;
  outcomes: GuessOutcome[];
  title?: string;
  artist?: string;
  art?: string;
  source?: string;
  trackId?: string;
}

type DailyMap = Record<string, DailyRecord>;

/** Matches `TTL.daily` — a record outliving the snapshot it describes is noise. */
const KEEP_DAYS = 3;

export const dailyKey = (poolId: string, stamp = utcDateStamp()) => `${poolId}:${stamp}`;

let cached: DailyMap | null = null;
const listeners = new Set<() => void>();
const SERVER_SNAPSHOT: DailyMap = {};

function read(): DailyMap {
  if (typeof window === 'undefined') return SERVER_SNAPSHOT;
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as DailyMap;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function onStorage(e: StorageEvent) {
  if (e.key !== null && e.key !== KEY) return;
  cached = null;
  listeners.forEach((l) => l());
}

export function subscribeDaily(cb: () => void): () => void {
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

export function loadDaily(): DailyMap {
  if (typeof window === 'undefined') return SERVER_SNAPSHOT;
  if (!cached) cached = read();
  return cached;
}

export const loadDailyServer = () => SERVER_SNAPSHOT;

/** Look up today's record for a pool. Undefined means "not played yet". */
export function getDailyRecord(poolId: string, stamp = utcDateStamp()): DailyRecord | undefined {
  return loadDaily()[dailyKey(poolId, stamp)];
}

/**
 * Store a finished daily. Prunes anything older than {@link KEEP_DAYS} on the
 * way through, so the map cannot grow without bound as playlists accumulate.
 */
export function recordDaily(poolId: string, record: DailyRecord): void {
  const cutoff = utcDateStamp(new Date(Date.now() - KEEP_DAYS * 86_400_000));

  const next: DailyMap = {};
  for (const [k, v] of Object.entries(loadDaily())) {
    // String comparison is safe: the stamps are zero-padded ISO dates.
    if (v.stamp >= cutoff) next[k] = v;
  }
  next[dailyKey(poolId, record.stamp)] = record;

  cached = next;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* private browsing or a full quota — not worth failing a round over */
  }
  listeners.forEach((l) => l());
}
