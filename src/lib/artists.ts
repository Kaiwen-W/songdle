import 'server-only';
import { getAlbumTracks, getArtistAlbums, getArtistTop, searchArtists as dzSearchArtists, toPoolTrack } from './deezer';
import {
  fetchArtistAlbumTracks as spFetchArtistAlbumTracks,
  fetchArtistTopTracks as spFetchArtistTopTracks,
  searchArtists as spSearchArtists,
  spotifyConfigured,
} from './spotify';
import { dedupeTracks } from './dedupe';
import { AppError } from './errors';
import type { ArtistDepth, PoolTrack, Source } from './types';

/**
 * Artist mode (§8), Deezer-backed.
 *
 * Spotify's equivalents live in `spotify.ts` and are wired through the same
 * `PoolDescriptor`, but its Web API currently 403s for client-credentials apps
 * whose owner has no Premium subscription, so Deezer is the working path.
 */

export interface ArtistSummary {
  source: Source;
  id: string;
  name: string;
  art?: string;
  /** Rough popularity signal, used only to order search results. */
  fans?: number;
}

/**
 * Order search results by audience size.
 *
 * Deezer's own relevance ranking buries famous artists behind namesakes: a
 * search for "queen" returns four artists with ~100 followers each before the
 * real Queen, which has 12.7 million. Whoever the player means is almost always
 * the biggest one, so sort by it rather than trusting the upstream order.
 */
const byPopularity = (a: ArtistSummary, b: ArtistSummary) => (b.fans ?? 0) - (a.fans ?? 0);

export async function searchArtists(query: string, source: Source = 'dz'): Promise<ArtistSummary[]> {
  if (source === 'sp') {
    if (!spotifyConfigured()) throw new AppError('not-configured', 'Spotify artist search unavailable', 503);
    const found = await spSearchArtists(query);
    return found
      .map((a) => ({ source: 'sp' as const, id: a.id, name: a.name, art: a.art, fans: a.followers }))
      .sort(byPopularity);
  }

  const r = await dzSearchArtists(query, 25);
  if (!r.ok) throw new AppError('upstream', `deezer artist search: ${r.error.message}`, 502);
  return (r.data.data ?? [])
    .map((a) => ({
      source: 'dz' as const,
      id: String(a.id),
      name: a.name,
      art: a.picture_medium,
      fans: a.nb_fan,
    }))
    .sort(byPopularity)
    // Fetch a wide net to sort over, but only show a usable shortlist.
    .slice(0, 10);
}

/**
 * Collect one artist's tracks at the requested depth.
 *
 * Deep pools are built artist-by-artist across separate requests rather than in
 * one long-running handler (§8) — a ten-artist deep pool is hundreds of calls
 * and would blow past a serverless function timeout.
 */
export async function fetchArtistTracks(
  artistId: string,
  depth: ArtistDepth,
  source: Source = 'dz',
): Promise<PoolTrack[]> {
  if (source === 'sp') {
    if (!spotifyConfigured()) throw new AppError('not-configured', 'Spotify artist pools unavailable', 503);
    const raw =
      depth === 'hits'
        ? await spFetchArtistTopTracks(artistId)
        : await spFetchArtistAlbumTracks(artistId, depth);
    // Top tracks are already one-per-song; Albums and Deep need dedup (§8).
    return depth === 'hits' ? raw : dedupeTracks(raw, 'title');
  }

  if (depth === 'hits') {
    const top = await getArtistTop(artistId, 50);
    if (!top.ok) throw new AppError('upstream', `deezer artist top: ${top.error.message}`, 502);
    return (top.data.data ?? []).filter((t) => t.preview).map(toPoolTrack);
  }

  const albums = await getArtistAlbums(artistId);
  if (!albums.ok) throw new AppError('upstream', `deezer artist albums: ${albums.error.message}`, 502);

  // "Albums" is studio albums only; "Deep" adds singles and EPs (§8).
  const wanted = (albums.data.data ?? []).filter((a) =>
    depth === 'deep' ? true : (a.record_type ?? 'album') === 'album',
  );

  const tracks: PoolTrack[] = [];
  for (const album of wanted) {
    const at = await getAlbumTracks(album.id);
    if (!at.ok) continue; // one bad album shouldn't sink the whole artist
    for (const t of at.data.data ?? []) {
      if (!t.preview) continue;
      const pt = toPoolTrack(t);
      pt.releaseDate ??= album.release_date;
      tracks.push(pt);
    }
  }

  // Mandatory for Albums and Deep: discographies are mostly remasters,
  // reissues, live cuts, and radio edits (§8). Scoped to one artist, so group
  // on title alone — see the keyBy note in dedupe.ts.
  return dedupeTracks(tracks, 'title');
}
