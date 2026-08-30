import { describe, expect, it } from 'vitest';
import { parseArtistList, parseDepth, parseDescriptor, parseIndex, parseSource } from './validate';
import { MAX_ARTISTS } from './config';
import { AppError } from './errors';

/**
 * These guards sit on the public API. A descriptor is not just data — it is an
 * instruction to go and do upstream work — so the interesting cases are the
 * rejections, not the happy path.
 */

const reject = (fn: () => unknown) => {
  expect(fn).toThrow(AppError);
};

describe('parseDescriptor', () => {
  it('accepts the three real shapes', () => {
    expect(parseDescriptor({ kind: 'deezer-playlist', playlistId: '1306931615' })).toEqual({
      kind: 'deezer-playlist',
      playlistId: '1306931615',
    });
    expect(parseDescriptor({ kind: 'spotify-playlist', playlistId: '37i9dQZF1DX4UtSsGT1Sbe' })).toEqual({
      kind: 'spotify-playlist',
      playlistId: '37i9dQZF1DX4UtSsGT1Sbe',
    });
    expect(
      parseDescriptor({ kind: 'artists', source: 'dz', artistIds: ['412'], depth: 'deep' }),
    ).toEqual({ kind: 'artists', source: 'dz', artistIds: ['412'], depth: 'deep' });
  });

  it('rejects a non-object or an unknown kind', () => {
    reject(() => parseDescriptor(null));
    reject(() => parseDescriptor('deezer-playlist'));
    reject(() => parseDescriptor([]));
    reject(() => parseDescriptor({ kind: 'nonsense' }));
    // The old nested ternary sent anything unrecognised into the artist
    // builder, where it died as a TypeError reported as a generic 502.
    reject(() => parseDescriptor({ kind: 'artists-v2', artistIds: ['1'] }));
  });

  it('rejects a playlistId that is not a plain id', () => {
    reject(() => parseDescriptor({ kind: 'deezer-playlist', playlistId: '../../etc/passwd' }));
    reject(() => parseDescriptor({ kind: 'deezer-playlist', playlistId: '' }));
    reject(() => parseDescriptor({ kind: 'deezer-playlist', playlistId: 123 }));
  });

  it('caps artistIds, so one request cannot demand a huge discography build', () => {
    const many = Array.from({ length: MAX_ARTISTS + 1 }, (_, i) => String(i + 1));
    reject(() => parseDescriptor({ kind: 'artists', artistIds: many, depth: 'deep' }));
  });

  it('rejects an empty or malformed artistIds list', () => {
    reject(() => parseDescriptor({ kind: 'artists', artistIds: [] }));
    reject(() => parseDescriptor({ kind: 'artists', artistIds: ['ok', { id: 'no' }] }));
  });

  it('falls back to safe defaults for depth and source rather than throwing', () => {
    const d = parseDescriptor({ kind: 'artists', artistIds: ['1'], depth: 'ludicrous', source: 'xx' });
    expect(d).toMatchObject({ depth: 'hits', source: 'dz' });
  });
});

describe('parseDepth / parseSource', () => {
  it('passes valid values through and defaults anything else', () => {
    expect(parseDepth('deep')).toBe('deep');
    expect(parseDepth(undefined)).toBe('hits');
    expect(parseDepth('__proto__')).toBe('hits');
    expect(parseSource('sp')).toBe('sp');
    expect(parseSource(null)).toBe('dz');
  });
});

describe('parseArtistList', () => {
  it('keeps id and name, defaulting a missing name to the id', () => {
    expect(parseArtistList([{ id: '412', name: 'Queen' }, { id: '13' }])).toEqual([
      { id: '412', name: 'Queen' },
      { id: '13', name: '13' },
    ]);
  });

  it('rejects an empty list, an over-long list, and bad ids', () => {
    reject(() => parseArtistList([]));
    reject(() => parseArtistList(Array.from({ length: MAX_ARTISTS + 1 }, () => ({ id: '1' }))));
    reject(() => parseArtistList([{ name: 'no id' }]));
  });

  it('reports as no-artists, not as a playlist problem', () => {
    // This route is reached from the artist picker, where "paste a playlist
    // link" is the wrong thing to tell someone.
    expect(() => parseArtistList([])).toThrow(expect.objectContaining({ code: 'no-artists' }));
  });
});

describe('parseIndex', () => {
  it('accepts an in-range integer and defaults a missing one to 0', () => {
    expect(parseIndex(0, 3)).toBe(0);
    expect(parseIndex(2, 3)).toBe(2);
    expect(parseIndex(undefined, 3)).toBe(0);
  });

  it('rejects out-of-range and non-integer indices', () => {
    // This is the guard that stops a replayed step writing a hole into
    // byArtist, which then crashed the final combine with a bare TypeError.
    reject(() => parseIndex(3, 3));
    reject(() => parseIndex(-1, 3));
    reject(() => parseIndex(1.5, 3));
    reject(() => parseIndex('2', 3));
    reject(() => parseIndex(Number.NaN, 3));
  });

  it('reports a sequencing failure, not a playlist problem', () => {
    expect(() => parseIndex(9, 3)).toThrow(
      expect.objectContaining({ code: 'build-out-of-sequence' }),
    );
  });
});
