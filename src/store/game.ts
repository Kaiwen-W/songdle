'use client';

import { create } from 'zustand';
import { fragmentPlayer } from '@/lib/audio';
import { recordResult } from '@/lib/stats';
import { getDailyRecord, recordDaily } from '@/lib/daily';
import { utcDateStamp } from '@/lib/date';
import { trackKey } from '@/lib/types';
import type { ClientPool, ClientRound, ApiError } from '@/lib/client-types';
import type { GameMode, GuessOutcome } from '@/lib/types';

/**
 * Client game state.
 *
 * Holds the candidate list (the autocomplete needs it) but never the answer —
 * correctness is decided server-side and only arrives in `round.track` once the
 * round is over (§6).
 */

const ROUND_KEY = 'songdle:roundId';
/**
 * The pool's source descriptor, persisted so navigating to /play or refreshing
 * can rebuild the pool rather than dumping the player back on the landing page.
 * Only the descriptor is stored — the 500-track list is refetched, since the
 * server can reconstruct it and sessionStorage is not the place for it (§4).
 */
const POOL_KEY = 'songdle:poolDescriptor';
/** How many recent answers to keep out of the rotation (endless/set only). */
const RECENT_LIMIT = 12;

type Phase = 'idle' | 'loading' | 'playing' | 'error';

interface GameState {
  pool: ClientPool | null;
  round: ClientRound | null;
  mode: GameMode;
  phase: Phase;
  error: ApiError | null;
  /** Cumulative score for set-of-5. */
  setIndex: number;
  setScores: number[];
  /**
   * Per-song guess outcomes, parallel to {@link GameState.setScores}. `setScores`
   * keeps only a slot count, which is not enough to draw a share grid.
   */
  setGrids: GuessOutcome[][];
  recentKeys: string[];
  /**
   * Track keys already guessed in the CURRENT round, so the autocomplete can
   * stop the player spending a second slot on a song they have already tried.
   *
   * Client-side only. `toView` deliberately never echoes `guessedKey` back, and
   * widening that projection is not worth it here — the cost is that a mid-round
   * refresh starts this list empty again.
   */
  guessedKeys: string[];

  loadPool: (input: string) => Promise<void>;
  setPool: (pool: ClientPool) => void;
  /** Rebuild the pool from its persisted descriptor after a navigation. */
  rehydratePool: () => Promise<boolean>;
  /**
   * Clear set progress so a new "set of 5" starts at song 1.
   *
   * Without this, finishing a set left `setIndex` at SET_LENGTH forever —
   * `reset()` was the only thing that cleared it, and only CHANGE PLAYLIST calls
   * that. Starting a second set re-rendered the previous set's results screen
   * and never left it.
   */
  startSet: () => void;
  startRound: (mode?: GameMode) => Promise<void>;
  /** Returns true if an in-progress round was adopted. */
  resumeRound: (expected?: { mode?: GameMode; poolId?: string }) => Promise<boolean>;
  /** Shared implementation behind {@link GameState.guess} and {@link GameState.skip}. */
  move: (path: 'guess' | 'skip', body?: unknown) => Promise<void>;
  guess: (trackKey: string, label: string) => Promise<void>;
  skip: () => Promise<void>;
  clearError: () => void;
  reset: () => void;
}

async function post<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json();
  if (!res.ok) throw data as ApiError;
  return data as T;
}

export const useGame = create<GameState>((set, get) => ({
  pool: null,
  round: null,
  mode: 'endless',
  phase: 'idle',
  error: null,
  setIndex: 0,
  setScores: [],
  setGrids: [],
  recentKeys: [],
  guessedKeys: [],

  clearError: () => set({ error: null, phase: get().pool ? 'playing' : 'idle' }),

  startSet: () => set({ setIndex: 0, setScores: [], setGrids: [] }),

  setPool: (pool) => {
    try {
      sessionStorage.setItem(POOL_KEY, JSON.stringify(pool.descriptor));
    } catch {
      /* non-fatal: the player just loses pool persistence across navigation */
    }
    set({ pool, phase: 'idle', error: null, recentKeys: [] });
  },

  async loadPool(input) {
    set({ phase: 'loading', error: null });
    try {
      const pool = await post<ClientPool>('/api/pool', { input });
      get().setPool(pool);
    } catch (e) {
      set({ error: e as ApiError, phase: 'error' });
    }
  },

  async rehydratePool() {
    if (get().pool) return true;
    const raw = typeof window === 'undefined' ? null : sessionStorage.getItem(POOL_KEY);
    if (!raw) return false;

    set({ phase: 'loading' });
    try {
      const pool = await post<ClientPool>('/api/pool', { descriptor: JSON.parse(raw) });
      set({ pool, phase: 'idle' });
      return true;
    } catch (e) {
      set({ error: e as ApiError, phase: 'error' });
      return false;
    }
  },

  async startRound(mode) {
    const { pool, recentKeys } = get();
    if (!pool) return;
    const nextMode = mode ?? get().mode;

    // guessedKeys is per-round, so it clears alongside the decoded audio.
    set({ phase: 'loading', error: null, round: null, guessedKeys: [] });
    fragmentPlayer().reset();

    try {
      const round = await post<ClientRound>('/api/round', {
        poolId: pool.poolId,
        mode: nextMode,
        // Lets the server rebuild an evicted pool instead of erroring (§4).
        descriptor: pool.descriptor,
        // Deliberately omitted for daily: excluding a player's own history
        // would make the answer depend on who is asking (§4).
        recentKeys: nextMode === 'daily' ? undefined : recentKeys,
      });
      sessionStorage.setItem(ROUND_KEY, round.roundId);
      set({ round, mode: nextMode, phase: 'playing' });
    } catch (e) {
      set({ error: e as ApiError, phase: 'error' });
    }
  },

  /**
   * Resume a round after a refresh rather than losing progress (§6).
   *
   * Only an *in-progress* round for the pool and mode being played is adopted.
   * Without those checks, finishing a round and then deliberately starting a new
   * game re-adopts the finished one from sessionStorage and the player lands on
   * a stale result screen instead of a fresh song.
   */
  async resumeRound(expected) {
    const roundId = typeof window !== 'undefined' ? sessionStorage.getItem(ROUND_KEY) : null;
    if (!roundId) return false;
    try {
      const res = await fetch(`/api/round/${roundId}`);
      if (!res.ok) {
        // An expired round starts a fresh one rather than erroring (§6).
        sessionStorage.removeItem(ROUND_KEY);
        return false;
      }
      const round = (await res.json()) as ClientRound;

      const stale =
        round.status !== 'in-progress' ||
        (expected?.mode && round.mode !== expected.mode) ||
        (expected?.poolId && round.poolId !== expected.poolId);

      if (stale) {
        sessionStorage.removeItem(ROUND_KEY);
        return false;
      }

      set({ round, mode: round.mode, phase: 'playing' });
      return true;
    } catch {
      sessionStorage.removeItem(ROUND_KEY);
      return false;
    }
  },

  /**
   * Both moves are the same round-advancing request; only the path and body
   * differ. The server decides correctness either way (§6).
   */
  async move(path, body) {
    const { round } = get();
    if (!round || round.status !== 'in-progress') return;
    try {
      const next = await post<ClientRound>(`/api/round/${round.roundId}/${path}`, body);
      set({ round: next });
      finishIfOver(next, set, get);
    } catch (e) {
      set({ error: e as ApiError });
    }
  },

  async guess(key, label) {
    const before = get().round?.guesses.length ?? 0;
    await get().move('guess', { trackKey: key, label });

    // Only remember it once the server has actually consumed a slot. A failed
    // request leaves the round untouched, so that guess must stay available to
    // retry rather than being struck off the list.
    if ((get().round?.guesses.length ?? 0) > before) {
      set({ guessedKeys: [...get().guessedKeys, key] });
    }
  },

  skip() {
    return get().move('skip');
  },

  reset() {
    fragmentPlayer().reset();
    sessionStorage.removeItem(ROUND_KEY);
    set({
      pool: null,
      round: null,
      phase: 'idle',
      error: null,
      setIndex: 0,
      setScores: [],
      setGrids: [],
      recentKeys: [],
      guessedKeys: [],
    });
  },
}));

/** Record stats and set progress exactly once, when a round ends. */
function finishIfOver(
  round: ClientRound,
  set: (partial: Partial<GameState>) => void,
  get: () => GameState,
) {
  if (round.status === 'in-progress') return;

  const won = round.status === 'won';
  const state = get();

  // A daily already recorded today means this is a replay that slipped past the
  // guard (a resumed round, say). Counting it again would inflate played, won,
  // and the streak — the exact corruption the guard exists to prevent.
  const replayedDaily = round.mode === 'daily' && getDailyRecord(round.poolId) !== undefined;
  if (!replayedDaily) recordResult(won, round.guesses.length);

  if (round.mode === 'daily' && !replayedDaily) {
    recordDaily(round.poolId, {
      stamp: utcDateStamp(),
      poolName: state.pool?.name ?? 'this playlist',
      won,
      outcomes: round.guesses.map((g) => g.outcome),
      title: round.track?.title,
      artist: round.track?.artist,
      art: round.track?.art,
      source: round.track?.source,
      trackId: round.track?.id,
    });
  }

  const patch: Partial<GameState> = {};

  if (round.track) {
    // trackKey(), not a hand-rolled template — the namespacing rule has one
    // definition, and recentKeys silently stops excluding anything if it drifts.
    const key = trackKey(round.track);
    patch.recentKeys = [key, ...state.recentKeys.filter((k) => k !== key)].slice(0, RECENT_LIMIT);
  }

  if (state.mode === 'set') {
    patch.setScores = [...state.setScores, won ? round.guesses.length : 0];
    patch.setGrids = [...state.setGrids, round.guesses.map((g) => g.outcome)];
    patch.setIndex = state.setIndex + 1;
  }

  set(patch);
}
