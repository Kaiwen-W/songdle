import { describe, expect, it } from 'vitest';
import { dedupeTracks, capRoundRobin } from './dedupe';
import type { PoolTrack } from './types';

/**
 * Pool shaping (§8). Without dedup a long-running artist's discography is
 * majority duplicates and the autocomplete becomes unusable.
 */

const pt = (over: Partial<PoolTrack>): PoolTrack => ({
  source: 'dz',
  id: Math.random().toString(36).slice(2),
  title: 'T',
  artist: 'A',
  durationMs: 200_000,
  ...over,
});

describe('dedupeTracks', () => {
  it('collapses a discography down to one representative per song', () => {
    const out = dedupeTracks([
      pt({ title: 'Get Lucky', artist: 'Daft Punk', popularity: 50 }),
      pt({ title: 'Get Lucky - Radio Edit', artist: 'Daft Punk', popularity: 80 }),
      pt({ title: 'Get Lucky (Deluxe Edition)', artist: 'Daft Punk', popularity: 10 }),
      pt({ title: 'One More Time', artist: 'Daft Punk', popularity: 90 }),
    ]);
    expect(out).toHaveLength(2);
    // Highest popularity wins.
    expect(out.find((t) => t.title.startsWith('Get Lucky'))?.popularity).toBe(80);
  });

  it('breaks a popularity tie toward the earliest release', () => {
    const out = dedupeTracks([
      pt({ title: 'Song', artist: 'A', popularity: 50, releaseDate: '2011-01-01' }),
      pt({ title: 'Song - Remastered', artist: 'A', popularity: 50, releaseDate: '1975-01-01' }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].releaseDate).toBe('1975-01-01');
  });

  it('keeps same-titled songs by different artists apart', () => {
    const out = dedupeTracks([
      pt({ title: 'Crazy', artist: 'Gnarls Barkley' }),
      pt({ title: 'Crazy', artist: 'Aerosmith' }),
    ]);
    expect(out).toHaveLength(2);
  });

  it("collapses one artist's pool on title alone, across credited artists", () => {
    // Real case from Queen's Deep pool: a discography reaches the tribute
    // concert (credited George Michael) and the predecessor band Smile. Two
    // identical titles in the autocomplete are unpickable.
    const out = dedupeTracks(
      [
        pt({ title: 'Somebody To Love', artist: 'Queen', popularity: 90 }),
        pt({ title: 'Somebody To Love', artist: 'George Michael', popularity: 20 }),
        pt({ title: 'Doing All Right', artist: 'Smile', popularity: 10 }),
        pt({ title: 'Doing All Right', artist: 'Queen', popularity: 40 }),
      ],
      'title',
    );
    expect(out).toHaveLength(2);
    expect(out.map((t) => t.artist).sort()).toEqual(['Queen', 'Queen']);
  });
});

describe('capRoundRobin', () => {
  it('spreads the cap evenly rather than letting one artist dominate', () => {
    const prolific = Array.from({ length: 100 }, (_, i) => pt({ title: `P${i}`, artist: 'Prolific' }));
    const sparse = Array.from({ length: 3 }, (_, i) => pt({ title: `S${i}`, artist: 'Sparse' }));

    const out = capRoundRobin([prolific, sparse], 10);
    expect(out).toHaveLength(10);
    // All three of the sparse artist's tracks survive.
    expect(out.filter((t) => t.artist === 'Sparse')).toHaveLength(3);
  });

  it('returns everything when under the cap', () => {
    const out = capRoundRobin([[pt({}), pt({})], [pt({})]], 500);
    expect(out).toHaveLength(3);
  });

  it('survives a sparse byArtist', () => {
    // An incremental artist build writes byArtist[index] at an arbitrary index,
    // so a retried or out-of-order step leaves holes — and `for…of` yields
    // `undefined` for a hole rather than skipping it, which used to throw
    // "Cannot read properties of undefined (reading 'length')" and surface as
    // an unexplained 502.
    const sparse: PoolTrack[][] = [];
    sparse[0] = [pt({ title: 'A' })];
    sparse[2] = [pt({ title: 'C' })];

    const out = capRoundRobin(sparse, 10);
    expect(out.map((t) => t.title).sort()).toEqual(['A', 'C']);
  });
});
