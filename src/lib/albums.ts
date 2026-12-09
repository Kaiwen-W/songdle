import 'server-only';
import { getAlbumTracks, searchAlbums as dzSearchAlbums } from './deezer';
import { AppError } from './errors';
import type { ClientAlbum, ClientAlbumTrack } from './client-types';

/**
 * Album lookup for the guess screen, Deezer-backed (no credentials).
 *
 * Pure catalogue reads: nothing here touches a round, so nothing here can leak
 * an answer. The player sees what any album page on Deezer would show them.
 */

export async function searchAlbums(query: string): Promise<ClientAlbum[]> {
  const r = await dzSearchAlbums(query, 25);
  if (!r.ok) throw new AppError('upstream', `deezer album search: ${r.error.message}`, 502);
  return (r.data.data ?? []).slice(0, 10).map((a) => ({
    id: String(a.id),
    title: a.title,
    artist: a.artist.name,
    art: a.cover_medium,
    trackCount: a.nb_tracks,
  }));
}

export async function fetchAlbumTracks(albumId: string): Promise<ClientAlbumTrack[]> {
  const r = await getAlbumTracks(Number(albumId));
  if (!r.ok) {
    if (r.error.code === 800) throw new AppError('bad-input', `deezer album ${albumId}: no data`, 404);
    throw new AppError('upstream', `deezer album tracks: ${r.error.message}`, 502);
  }
  // Tracks without a preview are kept: this list is for reading, not playing.
  return (r.data.data ?? []).map((t, i) => ({
    title: t.title_short || t.title,
    artist: t.artist.name,
    durationMs: t.duration * 1000,
    position: i + 1,
  }));
}
