'use client';

import { create } from 'zustand';
import { fragmentPlayer } from '@/lib/audio';
import { recordResult } from '@/lib/stats';
import { trackKey } from '@/lib/types';
import type { ClientPool, ClientRound, ApiError } from '@/lib/client-types';
import type { GameMode } from '@/lib/types';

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
  recentKeys: string[];

  loadPool: (input: string) => Promise<void>;
  setPool: (pool: ClientPool) => void;
  /** Rebuild the pool from its persisted descriptor after a navigation. */
  rehydratePool: () => Promise<boolean>;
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
  recentKeys: [],

  clearError: () => set({ error: null, phase: get().pool ? 'playing' : 'idle' }),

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

    set({ phase: 'loading', error: null, round: null });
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

  guess(key, label) {
    return get().move('guess', { trackKey: key, label });
  },

  skip() {
    return get().move('skip');
  },

  reset() {
    fragmentPlayer().reset();
    sessionStorage.removeItem(ROUND_KEY);
    set({ pool: null, round: null, phase: 'idle', error: null, setIndex: 0, setScores: [], recentKeys: [] });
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
  recordResult(won, round.guesses.length);

  const state = get();
  const patch: Partial<GameState> = {};

  if (round.track) {
    // trackKey(), not a hand-rolled template — the namespacing rule has one
    // definition, and recentKeys silently stops excluding anything if it drifts.
    const key = trackKey(round.track);
    patch.recentKeys = [key, ...state.recentKeys.filter((k) => k !== key)].slice(0, RECENT_LIMIT);
  }

  if (state.mode === 'set') {
    patch.setScores = [...state.setScores, won ? round.guesses.length : 0];
    patch.setIndex = state.setIndex + 1;
  }

  set(patch);
}
