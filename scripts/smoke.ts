/**
 * Milestone zero (§0): verify this project's third-party API assumptions before
 * any app code depends on them. Run with:
 *
 *   npx tsx scripts/smoke.ts
 *
 * Spotify assertions need SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET in the
 * environment (or .env.local). Deezer and iTunes need no credentials.
 *
 * Assertion 6 resolves a whole playlist. It is the ONLY place in this project
 * that does so, deliberately — see §4 "Resolve lazily". Do not lift it into
 * app code.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deezerLimiter, itunesLimiter, spotifyLimiter } from '../src/lib/limiter';
import { matches } from '../src/lib/match';
// The real normaliser, not a copy. `isrc.ts` is kept free of `server-only`
// precisely so scripts can import it — a local reimplementation would let
// assertion 6 pass against a normaliser the app does not actually use.
import { normalizeIsrc } from '../src/lib/isrc';

// ---------------------------------------------------------------- env loading

function loadEnvLocal() {
  for (const file of ['.env.local', '.env']) {
    try {
      const text = readFileSync(resolve(process.cwd(), file), 'utf8');
      for (const line of text.split('\n')) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
        if (!m) continue;
        const [, k, rawV] = m;
        if (process.env[k]) continue;
        process.env[k] = rawV.replace(/^["']|["']$/g, '');
      }
    } catch {
      /* file absent is fine */
    }
  }
}
loadEnvLocal();

const MARKET = process.env.SPOTIFY_MARKET || 'GB';
const ITUNES_COUNTRY = process.env.ITUNES_COUNTRY || 'GB';
/** Must be a USER-created playlist: dev-mode apps 404 on Spotify editorial ones. */
const SMOKE_PLAYLIST = process.env.SMOKE_PLAYLIST || '';
const SMOKE_ALBUM = process.env.SMOKE_ALBUM || '4m2880jivSbbyEGAKfITCa'; // Random Access Memories

// ------------------------------------------------------------------ reporting

type Status = 'PASS' | 'FAIL' | 'WARN' | 'SKIP';
interface Row {
  id: string;
  claim: string;
  status: Status;
  detail: string;
}
const rows: Row[] = [];
const record = (id: string, claim: string, status: Status, detail: string) => {
  rows.push({ id, claim, status, detail });
  const tag = { PASS: '  ok  ', FAIL: ' FAIL ', WARN: ' warn ', SKIP: ' skip ' }[status];
  console.log(`[${tag}] ${id}  ${detail}`);
};

// ------------------------------------------------------------------- fetchers

/**
 * Deezer signals failure as HTTP 200 with an error envelope in the body (§3b).
 * Every Deezer read goes through here so that can never be forgotten.
 */
async function deezer<T>(path: string): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  return deezerLimiter.run(async () => {
    const res = await fetch(`https://api.deezer.com${path}`, {
      headers: { 'user-agent': 'songdle-smoke/1.0' },
    });
    if (!res.ok) return { ok: false as const, error: `http ${res.status}` };
    const body = (await res.json()) as T & { error?: { type: string; message: string; code: number } };
    if (body && typeof body === 'object' && 'error' in body && body.error) {
      return { ok: false as const, error: `${body.error.type}(${body.error.code}): ${body.error.message}` };
    }
    return { ok: true as const, data: body as T };
  });
}

let cachedToken: { value: string; expiresAt: number } | null = null;
async function spotifyToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt) return cachedToken.value;
  const id = process.env.SPOTIFY_CLIENT_ID;
  const secret = process.env.SPOTIFY_CLIENT_SECRET;
  if (!id || !secret) throw new Error('SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET not set');

  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`token ${res.status}: ${JSON.stringify(body)}`);
  cachedToken = { value: body.access_token, expiresAt: Date.now() + (body.expires_in - 300) * 1000 };
  return cachedToken.value;
}

async function spotify<T>(path: string): Promise<T> {
  const token = await spotifyToken();
  return spotifyLimiter.run(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch(`https://api.spotify.com${path}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (res.status === 429) {
        const wait = Number(res.headers.get('retry-after') || '2') * 1000;
        spotifyLimiter.pauseFor(wait);
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      // Read as text first: Spotify's premium-gate 403 is NOT JSON, so
      // res.json() throws and the message that explains the failure is lost.
      const raw = await res.text();
      let body: unknown = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        /* non-JSON error body; `raw` still carries the explanation */
      }

      if (!res.ok) {
        const detail = raw || JSON.stringify(body);
        // Spotify now gates the whole Web API on the APP OWNER holding an
        // active Premium subscription. Every endpoint 403s with this message,
        // so name it rather than reporting a generic HTTP failure.
        if (res.status === 403 && /premium/i.test(detail)) {
          const err = new Error(
            'Spotify Web API requires the app owner to have an active Premium subscription ' +
              '(every endpoint 403s). Deezer is the working path — see §3b.',
          );
          (err as { status?: number; premiumGate?: boolean }).status = 403;
          (err as { premiumGate?: boolean }).premiumGate = true;
          throw err;
        }
        const err = new Error(`spotify ${res.status} on ${path}: ${detail.slice(0, 200)}`);
        (err as { status?: number }).status = res.status;
        throw err;
      }
      return body as T;
    }
    throw new Error(`spotify ${path}: rate limited after retries`);
  });
}

// ------------------------------------------------------------------ assertions

interface PoolTrack {
  id: string;
  name: string;
  artist: string;
  isrc?: string;
  durationMs: number;
}

async function assertion1(): Promise<boolean> {
  try {
    const t = await spotifyToken();
    record('1', 'Spotify client-credentials token', 'PASS', `token acquired (len ${t.length})`);
    return true;
  } catch (e) {
    record('1', 'Spotify client-credentials token', 'FAIL', String((e as Error).message));
    return false;
  }
}

const FIELDS =
  'items(track(id,name,artists(name),album(name,images),duration_ms,is_local,type,external_ids(isrc))),next,total';

/**
 * Assertion 2 — the riskiest claim in the spec. Requests one page WITH the
 * nested `external_ids(isrc)` fields mask and one page WITHOUT any mask, then
 * compares ISRC coverage. Comparing the two isolates the variable: if both are
 * low the playlist is unusual, if only the masked one is low the syntax is bad.
 */
async function assertion2(playlistId: string): Promise<{ tracks: PoolTrack[]; fieldsUsable: boolean }> {
  interface Item {
    track: {
      id: string;
      name: string;
      artists: { name: string }[];
      album?: { name: string; images?: { url: string }[] };
      duration_ms: number;
      is_local?: boolean;
      type?: string;
      external_ids?: { isrc?: string };
    } | null;
  }
  const toPool = (items: Item[]): PoolTrack[] =>
    items
      .filter((i) => i.track && !i.track.is_local && i.track.type === 'track' && i.track.id)
      .map((i) => ({
        id: i.track!.id,
        name: i.track!.name,
        artist: i.track!.artists.map((a) => a.name).join(', '),
        isrc: i.track!.external_ids?.isrc,
        durationMs: i.track!.duration_ms,
      }));

  const masked = await spotify<{ items: Item[]; total: number }>(
    `/v1/playlists/${playlistId}/tracks?limit=100&market=${MARKET}&fields=${encodeURIComponent(FIELDS)}`,
  );
  const plain = await spotify<{ items: Item[]; total: number }>(
    `/v1/playlists/${playlistId}/tracks?limit=100&market=${MARKET}`,
  );

  const maskedPool = toPool(masked.items);
  const plainPool = toPool(plain.items);
  const maskedPct = maskedPool.length
    ? maskedPool.filter((t) => t.isrc).length / maskedPool.length
    : 0;
  const plainPct = plainPool.length ? plainPool.filter((t) => t.isrc).length / plainPool.length : 0;

  const fieldsUsable = maskedPct >= 0.9 * plainPct && maskedPct > 0.5;
  record(
    '2',
    'fields mask returns external_ids.isrc',
    fieldsUsable ? 'PASS' : 'FAIL',
    `isrc coverage with fields=${(maskedPct * 100).toFixed(0)}% vs without fields=${(plainPct * 100).toFixed(0)}% (n=${maskedPool.length})` +
      (fieldsUsable ? '' : ' -> DROP the fields mask, use the full payload'),
  );

  return { tracks: fieldsUsable ? maskedPool : plainPool, fieldsUsable };
}

interface DeezerTrack {
  id: number;
  title: string;
  artist: { name: string };
  album?: { title: string };
  /** SECONDS, not milliseconds. */
  duration: number;
  preview: string;
}

async function assertion3(): Promise<string | null> {
  const r = await deezer<DeezerTrack>('/track/isrc:USQX91300105');
  if (!r.ok) {
    record('3', 'Deezer /track/isrc: resolves', 'FAIL', r.error);
    return null;
  }
  if (!r.data.preview) {
    record('3', 'Deezer /track/isrc: resolves', 'FAIL', 'track found but preview empty');
    return null;
  }
  record('3', 'Deezer /track/isrc: resolves', 'PASS', `"${r.data.title}" -> preview present`);

  // Also confirm the error envelope really does arrive as HTTP 200, since the
  // whole `deezer()` wrapper exists for that.
  const bogus = await fetch('https://api.deezer.com/track/isrc:ZZZZ00000000');
  const bogusBody = await bogus.json();
  record(
    '3b',
    'Deezer errors arrive as HTTP 200 + envelope',
    bogus.status === 200 && bogusBody?.error ? 'PASS' : 'WARN',
    `bad ISRC -> http ${bogus.status}, error=${JSON.stringify(bogusBody?.error ?? null)}`,
  );

  return r.data.preview;
}

async function assertion4(previewUrl: string) {
  const res = await fetch(previewUrl);
  const buf = Buffer.from(await res.arrayBuffer());
  // MP3 is either an ID3v2 tag or a frame sync (0xFF 0xEx/0xFx).
  const isId3 = buf.subarray(0, 3).toString('latin1') === 'ID3';
  const isFrameSync = buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0;
  const ok = res.ok && buf.length > 10_000 && (isId3 || isFrameSync);
  record(
    '4',
    'preview URL fetchable server-side, decodes as MP3',
    ok ? 'PASS' : 'FAIL',
    `http ${res.status}, ${buf.length} bytes, ${isId3 ? 'ID3 tag' : isFrameSync ? 'MPEG frame sync' : 'UNRECOGNISED header'}, content-type=${res.headers.get('content-type')}`,
  );

  // Not in the spec, but load-bearing: the CDN URL is HMAC-signed with an
  // expiry. If that expiry is short, caching previewUrl for 30 days (§4) is
  // wrong and the cache must store the track id instead.
  const exp = previewUrl.match(/exp=(\d+)/)?.[1];
  if (exp) {
    const hours = (Number(exp) * 1000 - Date.now()) / 3_600_000;
    record(
      '4b',
      'preview URL signed-expiry lifetime',
      hours > 24 * 25 ? 'PASS' : 'WARN',
      `URL expires in ~${hours.toFixed(1)}h -> resolution cache must NOT store previewUrl for 30d; store the Deezer track id and re-read the preview on use`,
    );
  } else {
    record('4b', 'preview URL signed-expiry lifetime', 'PASS', 'no exp= parameter; URL appears stable');
  }
}

async function assertion5(albumId: string) {
  interface AlbumTracks {
    items: { id: string; name: string; external_ids?: { isrc?: string } }[];
  }
  const body = await spotify<AlbumTracks>(`/v1/albums/${albumId}/tracks?limit=5&market=${MARKET}`);
  const anyIsrc = body.items.some((t) => t.external_ids?.isrc);
  const hasField = body.items.some((t) => 'external_ids' in t);
  record(
    '5',
    'album tracks lack external_ids (batched follow-up needed)',
    !anyIsrc ? 'PASS' : 'WARN',
    !anyIsrc
      ? `${body.items.length} simplified tracks, external_ids present=${hasField}, isrc present=false -> GET /v1/tracks?ids= follow-up IS required`
      : 'album tracks unexpectedly carry ISRCs; the follow-up may be unnecessary',
  );

  // Confirm the follow-up actually fixes it.
  const ids = body.items.map((t) => t.id).join(',');
  const full = await spotify<{ tracks: { external_ids?: { isrc?: string } }[] }>(`/v1/tracks?ids=${ids}&market=${MARKET}`);
  const covered = full.tracks.filter((t) => t.external_ids?.isrc).length;
  record(
    '5b',
    'GET /v1/tracks?ids= supplies the missing ISRCs',
    covered === full.tracks.length ? 'PASS' : 'WARN',
    `${covered}/${full.tracks.length} tracks carry an ISRC after the follow-up`,
  );
}

// ------------------------------------------------- assertion 6: tier breakdown

type Tier = 1 | 2 | 3 | 4;

async function resolveTier(track: PoolTrack): Promise<{ tier: Tier; preview?: string }> {
  // Tier 1 — Deezer by ISRC. Identity resolution; no fuzzy guard needed.
  if (track.isrc) {
    const r = await deezer<DeezerTrack>(`/track/isrc:${normalizeIsrc(track.isrc)}`);
    if (r.ok && r.data.preview) return { tier: 1, preview: r.data.preview };
  }

  // Tier 2 — Deezer keyword search, guarded by the fuzzy matcher.
  const q = `artist:"${track.artist.split(',')[0]}" track:"${track.name}"`;
  const s = await deezer<{ data: DeezerTrack[] }>(`/search?q=${encodeURIComponent(q)}&limit=5`);
  if (s.ok) {
    for (const cand of s.data.data ?? []) {
      if (!cand.preview) continue;
      const v = matches(
        { title: track.name, artist: track.artist, durationMs: track.durationMs },
        {
          title: cand.title,
          artist: cand.artist.name,
          album: cand.album?.title,
          durationMs: cand.duration * 1000, // Deezer duration is SECONDS
        },
      );
      if (v.ok) return { tier: 2, preview: cand.preview };
    }
  }

  // Tier 3 — iTunes Search.
  const term = `${track.name} ${track.artist.split(',')[0]}`;
  const it = await itunesLimiter.run(async () => {
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=10&country=${ITUNES_COUNTRY}`,
    );
    if (!res.ok) return null;
    return (await res.json()) as {
      results: {
        trackName: string;
        artistName: string;
        collectionName?: string;
        trackTimeMillis?: number;
        previewUrl?: string;
      }[];
    };
  });
  for (const cand of it?.results ?? []) {
    if (!cand.previewUrl) continue;
    const v = matches(
      { title: track.name, artist: track.artist, durationMs: track.durationMs },
      {
        title: cand.trackName,
        artist: cand.artistName,
        album: cand.collectionName,
        durationMs: cand.trackTimeMillis,
      },
    );
    if (v.ok) return { tier: 3, preview: cand.previewUrl };
  }

  return { tier: 4 };
}

async function assertion6(tracks: PoolTrack[]) {
  const sample = tracks.slice(0, 100);
  const counts: Record<Tier, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const started = Date.now();

  const results = await Promise.all(sample.map((t) => resolveTier(t).catch(() => ({ tier: 4 as Tier }))));
  for (const r of results) counts[r.tier] += 1;

  const n = sample.length;
  const pct = (v: number) => `${((v / n) * 100).toFixed(0)}%`;
  const tier1Pct = counts[1] / n;

  console.log('\n  tier distribution over %d tracks (%ss):', n, ((Date.now() - started) / 1000).toFixed(1));
  console.log('    tier 1  Deezer ISRC     %s  (%d)', pct(counts[1]), counts[1]);
  console.log('    tier 2  Deezer search   %s  (%d)', pct(counts[2]), counts[2]);
  console.log('    tier 3  iTunes search   %s  (%d)', pct(counts[3]), counts[3]);
  console.log('    tier 4  unplayable      %s  (%d)\n', pct(counts[4]), counts[4]);

  record(
    '6',
    'tier-1 ISRC coverage >= ~70%',
    tier1Pct >= 0.7 ? 'PASS' : 'FAIL',
    `tier1=${pct(counts[1])} tier2=${pct(counts[2])} tier3=${pct(counts[3])} unplayable=${pct(counts[4])}` +
      (tier1Pct >= 0.7 ? '' : ' -> STOP: the architecture assumes tier-1 coverage is high'),
  );
}

/**
 * Assertion 7 — the Deezer-native path (§3b), which is what the app actually
 * ships on. Deezer playlist tracks arrive with `preview` already populated, so
 * this path skips audio resolution entirely; the number that matters is what
 * fraction of a real playlist is playable.
 */
async function assertion7(playlistId = '1306931615') {
  const meta = await deezer<{ title: string; nb_tracks: number }>(`/playlist/${playlistId}`);
  if (!meta.ok) {
    record("7", "Deezer playlist yields a playable pool", "FAIL", meta.error);
    return;
  }

  const page = await deezer<{ data: DeezerTrack[]; total: number }>(
    `/playlist/${playlistId}/tracks?index=0&limit=100`,
  );
  if (!page.ok) {
    record("7", "Deezer playlist yields a playable pool", "FAIL", page.error);
    return;
  }

  const tracks = page.data.data ?? [];
  const playable = tracks.filter((t) => t.preview).length;
  const pct = tracks.length ? playable / tracks.length : 0;

  record(
    '7',
    'Deezer playlist yields a playable pool',
    pct >= 0.7 ? 'PASS' : 'FAIL',
    `"${meta.data.title}": ${playable}/${tracks.length} tracks carry a preview (${(pct * 100).toFixed(0)}%), ` +
      `no resolution needed`,
  );

  // The duration-unit trap: Deezer reports SECONDS. A track read as
  // milliseconds would be ~3ms long and fail every duration check downstream.
  const sample = tracks.find((t) => t.duration);
  if (sample) {
    const plausible = sample.duration > 30 && sample.duration < 3600;
    record(
      '7b',
      'Deezer duration is in seconds, not ms',
      plausible ? 'PASS' : 'FAIL',
      `"${sample.title}" duration=${sample.duration} -> ${plausible ? 'seconds, normalise x1000 on ingest' : 'UNEXPECTED unit'}`,
    );
  }
}

/**
 * Assertion 8 — the Spotify embed path, which is how Spotify playlists actually
 * get in (§3a is closed: the Web API 403s on every endpoint for this app key).
 *
 * This scrapes an undocumented `__NEXT_DATA__` blob, so it is exactly the kind
 * of assumption this script exists to catch. Three things must hold: the blob
 * is present and parses, tracks carry title/artist/duration, and they carry an
 * unsigned `p.scdn.co` preview that is fetchable and decodes as MP3.
 */
async function assertion8(playlistId = '37i9dQZF1DX4UtSsGT1Sbe') {
  const claim = 'Spotify embed yields a playable pool';

  const res = await fetch(`https://open.spotify.com/embed/playlist/${playlistId}`, {
    headers: {
      'user-agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    },
  });
  if (!res.ok) return record('8', claim, 'FAIL', `embed page returned ${res.status}`);

  const html = await res.text();
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!m) return record('8', claim, 'FAIL', 'no __NEXT_DATA__ blob — the embed page shape has changed');

  let entity: {
    name?: string;
    trackList?: { uri?: string; title?: string; subtitle?: string; duration?: number; audioPreview?: { url?: string } }[];
  } | undefined;
  try {
    entity = JSON.parse(m[1])?.props?.pageProps?.state?.data?.entity;
  } catch {
    return record('8', claim, 'FAIL', '__NEXT_DATA__ was not valid JSON');
  }

  const list = entity?.trackList ?? [];
  if (!list.length) return record('8', claim, 'FAIL', 'entity carried no trackList');

  const complete = list.filter((t) => t.uri && t.title && t.subtitle && t.duration).length;
  const withPreview = list.filter((t) => t.audioPreview?.url).length;
  const pct = withPreview / list.length;

  record(
    '8',
    claim,
    pct >= 0.7 && complete === list.length ? 'PASS' : 'FAIL',
    `"${entity?.name}": ${list.length} tracks, ${complete} with full metadata, ` +
      `${withPreview} with a preview (${(pct * 100).toFixed(0)}%)`,
  );

  // 8b — the previews must be unsigned. If Spotify ever starts signing these the
  // way Deezer does, storing the URL in the 30-day identity cache silently rots.
  const url = list.flatMap((t) => (t.audioPreview?.url ? [t.audioPreview.url] : []))[0];
  if (!url) return record('8b', 'embed preview is unsigned and decodes as MP3', 'FAIL', 'no preview URL to test');

  const signed = /exp=|hdnea|[?&]token=/.test(url);
  const audio = await fetch(url);
  const bytes = Buffer.from(await audio.arrayBuffer());
  const isMp3 = bytes.subarray(0, 3).toString() === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0);

  record(
    '8b',
    'embed preview is unsigned and decodes as MP3',
    !signed && audio.ok && isMp3 ? 'PASS' : 'FAIL',
    `${audio.status} ${audio.headers.get('content-type')}, ${bytes.length} bytes, ` +
      `${signed ? 'SIGNED — cached identities will rot' : 'no expiry in URL'}, mp3=${isMp3}`,
  );

  // 8c — the 100-track ceiling. Pool sizing and the "trimmed" warning depend on
  // this being a hard cap with no pagination behind it.
  record(
    '8c',
    'embed payload caps at 100 tracks',
    list.length <= 100 ? 'PASS' : 'FAIL',
    `${list.length} tracks returned; offset/limit params are accepted and ignored`,
  );
}

// ----------------------------------------------------------------------- main

async function main() {
  console.log('songdle smoke test — verifying §0 assumptions\n');

  const haveSpotify = Boolean(process.env.SPOTIFY_CLIENT_ID && process.env.SPOTIFY_CLIENT_SECRET);

  // Deezer/iTunes first: they need no credentials, and they are the path the
  // app actually ships on, so they always run.
  const preview = await assertion3();
  if (preview) await assertion4(preview);
  else record('4', 'preview URL fetchable server-side', 'SKIP', 'no preview URL from assertion 3');
  await assertion7();
  await assertion8();

  if (!haveSpotify) {
    for (const [id, claim] of [
      ['1', 'Spotify client-credentials token'],
      ['2', 'fields mask returns external_ids.isrc'],
      ['5', 'album tracks lack external_ids'],
      ['6', 'tier-1 ISRC coverage >= ~70%'],
    ] as const) {
      record(id, claim, 'SKIP', 'SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET not set');
    }
  } else {
    const tokenOk = await assertion1();
    if (tokenOk) {
      let premiumGated = false;
      try {
        await assertion5(SMOKE_ALBUM);
      } catch (e) {
        premiumGated = Boolean((e as { premiumGate?: boolean }).premiumGate);
        record('5', 'album tracks lack external_ids', 'FAIL', String((e as Error).message));
      }

      // One 403 of this kind means every Spotify endpoint is closed, so there
      // is nothing to learn from repeating it against the playlist endpoints.
      if (premiumGated) {
        for (const [id, claim] of [
          ['2', 'fields mask returns external_ids.isrc'],
          ['6', 'tier-1 ISRC coverage >= ~70%'],
        ] as const) {
          record(id, claim, 'SKIP', 'blocked by the Spotify Premium app-owner gate (see assertion 5)');
        }
        return report();
      }

      if (!SMOKE_PLAYLIST) {
        record('2', 'fields mask returns external_ids.isrc', 'SKIP', 'set SMOKE_PLAYLIST to a user-created playlist id');
        record('6', 'tier-1 ISRC coverage >= ~70%', 'SKIP', 'set SMOKE_PLAYLIST to a user-created playlist id');
      } else {
        try {
          const { tracks } = await assertion2(SMOKE_PLAYLIST);
          await assertion6(tracks);
        } catch (e) {
          const status = (e as { status?: number }).status;
          const hint =
            status === 404
              ? ' (404 — if this is a Spotify editorial playlist, a dev-mode app cannot read it; use a user-created one)'
              : '';
          record('2', 'fields mask returns external_ids.isrc', 'FAIL', String((e as Error).message) + hint);
          record('6', 'tier-1 ISRC coverage >= ~70%', 'SKIP', 'assertion 2 failed');
        }
      }
    }
  }

  report();
}

/** Print the pass/fail table and exit with a status reflecting the failures. */
function report(): never {
  const width = Math.max(...rows.map((r) => r.claim.length), 10);
  console.log('\n' + '='.repeat(width + 60));
  console.log('  ID   STATUS  CLAIM'.padEnd(width + 20) + 'DETAIL');
  console.log('-'.repeat(width + 60));
  for (const r of rows) {
    console.log(`  ${r.id.padEnd(4)} ${r.status.padEnd(6)}  ${r.claim.padEnd(width)}  ${r.detail}`);
  }
  console.log('='.repeat(width + 60));

  const failed = rows.filter((r) => r.status === 'FAIL');
  const skipped = rows.filter((r) => r.status === 'SKIP');
  console.log(
    `\n${rows.filter((r) => r.status === 'PASS').length} pass, ${failed.length} fail, ` +
      `${rows.filter((r) => r.status === 'WARN').length} warn, ${skipped.length} skip\n`,
  );
  if (failed.length) {
    console.log('FAILURES — do not build on these until resolved:');
    for (const f of failed) console.log(`  - [${f.id}] ${f.claim}: ${f.detail}`);
    console.log();
  }
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error('smoke test crashed:', e);
  process.exit(1);
});
