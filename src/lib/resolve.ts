import 'server-only';
import { kv } from './kv';
import { TTL } from './config';
import { getTrack, getTrackByIsrc, searchTracks, toPoolTrack } from './deezer';
import { searchItunes } from './itunes';
import { matches } from './match';
import { normalizeIsrc } from './isrc';
import type { AudioIdentity, PoolTrack } from './types';
import { trackKey } from './types';

/**
 * The single choke point for turning a metadata track into playable audio (§4).
 *
 * Everything undocumented lives behind this function — chiefly Deezer's
 * `/track/isrc:` endpoint — so a change upstream breaks one module rather than
 * the app.
 */

/** Namespaced by source — Spotify and Deezer ids collide otherwise (§4). */
const audioKey = (t: Pick<PoolTrack, 'source' | 'id'>) => `audio:${trackKey(t)}`;

/**
 * Resolve a track to an audio identity, caching the verdict — including
 * tier-4 "unplayable", so a known-dead track is never re-resolved.
 *
 * Returns an identity, never a playable URL: see {@link mintPreviewUrl}.
 */
export async function resolveAudio(track: PoolTrack): Promise<AudioIdentity> {
  const key = audioKey(track);
  const cached = await kv().get<AudioIdentity>(key);
  if (cached) return cached;

  const { identity, cacheable } = await resolveUncached(track);

  // A tier-4 verdict is cached only when it reflects the catalogue rather than
  // the weather. Persisting a transient network or quota failure would mark a
  // perfectly playable track unplayable for 30 days — and in daily mode that
  // desyncs players, since the seeded walk would skip it for some and not others.
  if (cacheable) await kv().set(key, identity, TTL.audio);
  return identity;
}

/** A "no data" miss is a fact about the catalogue; anything else is weather. */
const isTransient = (e: { code: number }) => e.code !== 800;

async function resolveUncached(
  track: PoolTrack,
): Promise<{ identity: AudioIdentity; cacheable: boolean }> {
  // --- Tier 0: the pool already carried its own audio.
  //
  // Both cases are identity, not search: the preview belongs to the very track
  // the playlist listed, so no fuzzy guard applies and none is wanted. A
  // Spotify embed pool has no ISRC at all, which would otherwise drop every one
  // of its tracks onto the tier-2/3 fuzzy path.
  if (track.previewUrl) {
    return { identity: { tier: 0, provider: 'spotify', url: track.previewUrl }, cacheable: true };
  }
  // Deezer-native pools already know their audio identity — no lookup at all.
  if (track.deezerId) {
    return { identity: { tier: 1, provider: 'deezer', deezerId: track.deezerId }, cacheable: true };
  }

  let sawTransientFailure = false;

  // --- Tier 1: Deezer by ISRC. Identity resolution, so no match guard needed.
  if (track.isrc) {
    const r = await getTrackByIsrc(normalizeIsrc(track.isrc));
    if (r.ok && r.data.preview) {
      return { identity: { tier: 1, provider: 'deezer', deezerId: r.data.id }, cacheable: true };
    }
    if (!r.ok && isTransient(r.error)) sawTransientFailure = true;
  }

  const subject = { title: track.title, artist: track.artist, durationMs: track.durationMs };
  // Deezer search takes a single artist; a comma-joined list matches nothing.
  const primaryArtist = track.artist.split(',')[0].trim();

  // --- Tier 2: Deezer keyword search, guarded by the fuzzy matcher.
  const s = await searchTracks(primaryArtist, track.title);
  if (s.ok) {
    for (const cand of s.data.data ?? []) {
      if (!cand.preview) continue;
      const c = toPoolTrack(cand);
      if (matches(subject, { title: c.title, artist: c.artist, album: c.album, durationMs: c.durationMs }).ok) {
        return { identity: { tier: 2, provider: 'deezer', deezerId: cand.id }, cacheable: true };
      }
    }
  } else if (isTransient(s.error)) {
    sawTransientFailure = true;
  }

  // --- Tier 3: iTunes Search.
  //
  // iTunes is the tier most likely to fail — IP-limited to ~20/min — so its
  // failures must reach `sawTransientFailure` just like Deezer's. Treating an
  // outage as "not in the catalogue" would cache a tier-4 verdict for 30 days.
  const itunes = await searchItunes(`${track.title} ${primaryArtist}`);
  if (itunes.ok) {
    for (const cand of itunes.results) {
      if (!cand.previewUrl) continue;
      const verdict = matches(subject, {
        title: cand.trackName,
        artist: cand.artistName,
        album: cand.collectionName,
        durationMs: cand.trackTimeMillis,
      });
      if (verdict.ok) return { identity: { tier: 3, provider: 'itunes', url: cand.previewUrl }, cacheable: true };
    }
  } else {
    sawTransientFailure = true;
  }

  // --- Tier 4: unplayable.
  return { identity: { tier: 4, provider: 'none' }, cacheable: !sawTransientFailure };
}

/**
 * Turn an identity into a URL that can actually be streamed, right now.
 *
 * Deezer signs preview URLs with a ~15 minute expiry and re-signs them on every
 * API call; a stale signature returns 403 (verified in scripts/smoke.ts, 4b).
 * So the URL is minted on demand and memoised only briefly — far shorter than
 * the 30-day identity cache it sits behind.
 *
 * iTunes and Spotify embed URLs carry no signature or expiry, so they are
 * already live and pass straight through.
 */
export async function mintPreviewUrl(identity: AudioIdentity): Promise<string | null> {
  if (identity.provider === 'none') return null;
  if (identity.provider === 'itunes' || identity.provider === 'spotify') return identity.url;

  const key = `preview:dz:${identity.deezerId}`;
  const cached = await kv().get<string>(key);
  if (cached) return cached;

  const r = await getTrack(identity.deezerId);
  if (!r.ok || !r.data.preview) return null;

  await kv().set(key, r.data.preview, TTL.previewUrl);
  return r.data.preview;
}
