import { describe, expect, it } from 'vitest';
import { matchAlbumToPool } from './album-match';
import type { ClientAlbumTrack, ClientTrack } from './client-types';

const pool: ClientTrack[] = [
  { key: 'dz:1', title: 'One More Time', artist: 'Daft Punk' },
  { key: 'dz:2', title: 'Digital Love', artist: 'Daft Punk' },
  { key: 'dz:3', title: 'Yesterday', artist: 'The Beatles' },
];

const track = (title: string, artist: string, position = 1): ClientAlbumTrack => ({
  title,
  artist,
  durationMs: 200_000,
  position,
});

describe('matchAlbumToPool', () => {
  it('matches an exact title and artist', () => {
    expect(matchAlbumToPool([track('One More Time', 'Daft Punk')], pool)).toEqual([pool[0]]);
  });

  it('ignores release qualifiers on the album side', () => {
    expect(matchAlbumToPool([track('Digital Love - Remastered 2011', 'Daft Punk')], pool)).toEqual([pool[1]]);
  });

  it('does not match the same title by a different artist', () => {
    expect(matchAlbumToPool([track('Yesterday', 'Leona Lewis')], pool)).toEqual([null]);
  });

  it('maps tracks absent from the pool to null, preserving order', () => {
    const out = matchAlbumToPool(
      [track('Aerodynamic', 'Daft Punk', 1), track('One More Time', 'Daft Punk', 2)],
      pool,
    );
    expect(out).toEqual([null, pool[0]]);
  });
});
