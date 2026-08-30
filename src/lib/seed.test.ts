import { describe, expect, it } from 'vitest';
import { poolIdFor, rng, seedFrom, seededPermutation, utcDateStamp } from './seed';
import type { PoolDescriptor } from './types';

/**
 * Daily mode's whole promise is that two people on the same pool get the same
 * song. That rests entirely on this module, and a regression here fails
 * SILENTLY — nobody notices until two players compare share grids. These are
 * the cheapest tests in the project and cover the most expensive failure.
 */

describe('seedFrom', () => {
  it('is stable for a given input', () => {
    expect(seedFrom('2026-08-30:abc')).toBe(seedFrom('2026-08-30:abc'));
  });

  it('separates adjacent inputs', () => {
    expect(seedFrom('2026-08-30:abc')).not.toBe(seedFrom('2026-08-31:abc'));
  });

  it('returns a 32-bit unsigned integer', () => {
    const s = seedFrom('anything');
    expect(Number.isInteger(s)).toBe(true);
    expect(s).toBeGreaterThanOrEqual(0);
    expect(s).toBeLessThanOrEqual(0xffffffff);
  });
});

describe('rng', () => {
  it('is deterministic for a seed and stays in [0,1)', () => {
    const a = Array.from({ length: 50 }, rng(12345));
    const next = rng(12345);
    const b = Array.from({ length: 50 }, next);
    expect(a).toEqual(b);
    for (const v of a) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe('seededPermutation', () => {
  it('is a true permutation — nothing dropped, nothing duplicated', () => {
    const order = seededPermutation(200, seedFrom('pool-x'));
    expect(order).toHaveLength(200);
    expect(new Set(order).size).toBe(200);
    expect([...order].sort((a, b) => a - b)).toEqual(Array.from({ length: 200 }, (_, i) => i));
  });

  it('gives the same order for the same seed', () => {
    const seed = seedFrom('2026-08-30:pool-x');
    expect(seededPermutation(100, seed)).toEqual(seededPermutation(100, seed));
  });

  it('gives a different order for a different seed', () => {
    const a = seededPermutation(100, seedFrom('2026-08-30:pool-x'));
    const b = seededPermutation(100, seedFrom('2026-08-31:pool-x'));
    expect(a).not.toEqual(b);
  });

  it('handles the degenerate sizes a tiny pool produces', () => {
    expect(seededPermutation(0, 1)).toEqual([]);
    expect(seededPermutation(1, 1)).toEqual([0]);
  });

  it('walks the SAME PREFIX regardless of how far the caller gets', () => {
    // The attempt budget counts candidates walked, not network calls, so a warm
    // and a cold cache must traverse an identical prefix. If they diverge, two
    // players fall through to different songs and daily mode quietly breaks.
    const seed = seedFrom('2026-08-30:pool-x');
    const full = seededPermutation(300, seed);
    expect(seededPermutation(300, seed).slice(0, 8)).toEqual(full.slice(0, 8));
  });
});

describe('poolIdFor', () => {
  const artists = (ids: string[]): PoolDescriptor => ({
    kind: 'artists',
    source: 'dz',
    artistIds: ids,
    depth: 'hits',
  });

  it('is order-insensitive over artistIds', () => {
    // The property that makes a shared daily link work: the same set of artists
    // picked in a different order must be the same pool.
    expect(poolIdFor(artists(['1', '2', '3']))).toBe(poolIdFor(artists(['3', '1', '2'])));
  });

  it('does not mutate the caller’s artistIds while sorting', () => {
    const ids = ['3', '1', '2'];
    poolIdFor(artists(ids));
    expect(ids).toEqual(['3', '1', '2']);
  });

  it('separates different artist sets and different depths', () => {
    expect(poolIdFor(artists(['1', '2']))).not.toBe(poolIdFor(artists(['1', '3'])));
    expect(poolIdFor(artists(['1']))).not.toBe(
      poolIdFor({ kind: 'artists', source: 'dz', artistIds: ['1'], depth: 'deep' }),
    );
  });

  it('namespaces by service — the same id on Spotify and Deezer is not one pool', () => {
    expect(poolIdFor({ kind: 'spotify-playlist', playlistId: 'X' })).not.toBe(
      poolIdFor({ kind: 'deezer-playlist', playlistId: 'X' }),
    );
  });

  it('is stable across calls', () => {
    const d: PoolDescriptor = { kind: 'deezer-playlist', playlistId: '1306931615' };
    expect(poolIdFor(d)).toBe(poolIdFor(d));
  });
});

describe('utcDateStamp', () => {
  it('uses UTC, so timezones agree on the day', () => {
    // 23:30 UTC on the 30th is already the 31st in Sydney and still the 30th in
    // Los Angeles. Both must resolve to the same puzzle.
    expect(utcDateStamp(new Date('2026-08-30T23:30:00Z'))).toBe('2026-08-30');
    expect(utcDateStamp(new Date('2026-08-31T00:30:00Z'))).toBe('2026-08-31');
  });

  it('formats as YYYY-MM-DD', () => {
    expect(utcDateStamp(new Date('2026-01-05T12:00:00Z'))).toBe('2026-01-05');
  });
});
