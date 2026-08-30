'use client';

/**
 * localStorage-backed preferences exposed as an external store.
 *
 * Reading localStorage during render would break hydration (the server has no
 * such value), and reading it in an effect means a synchronous setState that
 * cascades a second render. `useSyncExternalStore` is the sanctioned way to
 * read a client-only value: React renders the server snapshot, then swaps in
 * the real one without an extra state update.
 */

const KEY = 'songdle:reduce-effects';

let cached: boolean | null = null;
const listeners = new Set<() => void>();

function read(): boolean {
  try {
    return window.localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Another tab changing the preference fires `storage` here. Without adopting it
 * the two tabs disagree until one is reloaded — and the whole point of this
 * setting is that a player who wants the effects gone gets them gone.
 */
function onStorage(e: StorageEvent) {
  if (e.key !== null && e.key !== KEY) return;
  cached = null;
  listeners.forEach((l) => l());
}

export function subscribeReduceEffects(cb: () => void): () => void {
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

export function getReduceEffects(): boolean {
  if (cached === null) cached = read();
  return cached;
}

/** Effects are on by default, so the server snapshot is "not reduced". */
export const getReduceEffectsServer = () => false;

export function setReduceEffects(value: boolean) {
  cached = value;
  try {
    window.localStorage.setItem(KEY, value ? '1' : '0');
  } catch {
    /* storage unavailable; the toggle still works for this session */
  }
  listeners.forEach((l) => l());
}
