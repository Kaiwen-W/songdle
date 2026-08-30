import { MAX_ARTISTS } from './config';
import { AppError } from './errors';
import type { ArtistDepth, PoolDescriptor, Source } from './types';

/**
 * Runtime validation for the public API surface.
 *
 * Route bodies arrive as `unknown` and were previously cast straight to their
 * expected shape. That is fine for a well-behaved client and wrong for anything
 * else: a `PoolDescriptor` is not just data, it is an instruction to go and do
 * upstream work, and `{ kind: 'artists', artistIds: [ …200 ids… ], depth: 'deep' }`
 * asks a single handler to build a 200-artist discography — the exact thing the
 * incremental `/api/pool/artists` route exists to avoid.
 *
 * Kept free of `server-only` so it can be unit-tested directly.
 */

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const DEPTHS: ArtistDepth[] = ['hits', 'albums', 'deep'];
const SOURCES: Source[] = ['sp', 'dz'];

export const parseDepth = (v: unknown): ArtistDepth =>
  DEPTHS.includes(v as ArtistDepth) ? (v as ArtistDepth) : 'hits';

export const parseSource = (v: unknown): Source =>
  SOURCES.includes(v as Source) ? (v as Source) : 'dz';

/** Playlist ids are alphanumeric on both services; anything else is a typo or an attack. */
function assertPlaylistId(v: unknown): string {
  if (typeof v !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(v)) {
    throw new AppError('bad-input', `invalid playlistId: ${String(v).slice(0, 40)}`);
  }
  return v;
}

function assertArtistIds(v: unknown): string[] {
  if (!Array.isArray(v) || v.length === 0) {
    throw new AppError('bad-input', 'descriptor.artistIds must be a non-empty array');
  }
  if (v.length > MAX_ARTISTS) {
    throw new AppError('bad-input', `at most ${MAX_ARTISTS} artists (got ${v.length})`);
  }
  return v.map((id) => {
    if (typeof id !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(id)) {
      throw new AppError('bad-input', `invalid artistId: ${String(id).slice(0, 40)}`);
    }
    return id;
  });
}

/**
 * Narrow an untrusted body field to a `PoolDescriptor`, or throw a typed
 * `bad-input` rather than letting a malformed shape become a generic 502
 * further down.
 */
export function parseDescriptor(raw: unknown): PoolDescriptor {
  if (!isObject(raw)) throw new AppError('bad-input', 'descriptor must be an object');

  switch (raw.kind) {
    case 'spotify-playlist':
    case 'deezer-playlist':
      return { kind: raw.kind, playlistId: assertPlaylistId(raw.playlistId) };
    case 'artists':
      return {
        kind: 'artists',
        source: parseSource(raw.source),
        artistIds: assertArtistIds(raw.artistIds),
        depth: parseDepth(raw.depth),
      };
    default:
      throw new AppError('bad-input', `unknown descriptor kind: ${String(raw.kind).slice(0, 40)}`);
  }
}

/**
 * The artist list for one incremental build step.
 *
 * Throws `no-artists` rather than `bad-input`: this route is reached from the
 * artist picker, where "paste a playlist link" is the wrong thing to tell
 * someone.
 */
export function parseArtistList(raw: unknown): { id: string; name: string }[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new AppError('no-artists', 'artists must be a non-empty array');
  }
  if (raw.length > MAX_ARTISTS) {
    throw new AppError('no-artists', `at most ${MAX_ARTISTS} artists (got ${raw.length})`);
  }
  return raw.map((a) => {
    if (!isObject(a) || typeof a.id !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(a.id)) {
      throw new AppError('no-artists', 'each artist needs a valid id');
    }
    return { id: a.id, name: typeof a.name === 'string' ? a.name : a.id };
  });
}

/**
 * The step index for an incremental build.
 *
 * Range-checking this is what stops a replayed or out-of-order step writing
 * `byArtist[index]` past the end of the array and leaving holes behind.
 */
export function parseIndex(raw: unknown, length: number): number {
  const index = raw ?? 0;
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= length) {
    throw new AppError(
      'build-out-of-sequence',
      `index ${String(index)} out of range for ${length} artists`,
    );
  }
  return index;
}
