import { createHash } from 'node:crypto';
import type { PoolDescriptor } from './types';

/**
 * Deterministic seeding for round selection (§4, §7).
 *
 * Daily mode's whole promise — two people on the same pool get the same song —
 * rests on this being a *seeded ordered walk* rather than a random retry loop.
 * With a retry loop, a player whose first pick happens to be unplayable falls
 * through to a different song than someone with a warmer cache, and the shared
 * puzzle silently stops being shared.
 */

/** Stable 32-bit unsigned seed derived from a string. */
export function seedFrom(input: string): number {
  const digest = createHash('sha256').update(input).digest();
  return digest.readUInt32BE(0);
}

/** mulberry32 — small, fast, and identical on every platform. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Seeded Fisher-Yates over indices [0, n). The caller walks this in order and
 * takes the first track that resolves.
 */
export function seededPermutation(n: number, seed: number): number[] {
  const order = Array.from({ length: n }, (_, i) => i);
  const next = rng(seed);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/**
 * Stable pool id: `hash(source + playlistId | sortedArtistIds + depth)` (§4).
 * Sorting the artist ids means the same set picked in a different order maps to
 * the same pool, which is what makes a shared daily link work.
 */
export function poolIdFor(descriptor: PoolDescriptor): string {
  const canonical =
    descriptor.kind === 'artists'
      ? `artists|${descriptor.source}|${[...descriptor.artistIds].sort().join(',')}|${descriptor.depth}`
      : `${descriptor.kind}|${descriptor.playlistId}`;
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

/**
 * Re-exported so existing callers and `seed.test.ts` keep importing it from
 * here. It lives in `date.ts` because this module imports `node:crypto`, which
 * makes it unreachable from the client — and the daily already-played guard has
 * to agree with `createRound` on which day it is.
 */
export { utcDateStamp } from './date';
