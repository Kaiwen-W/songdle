# SONGDLE

Name the song from a tenth of a second. Wrong guesses and skips unlock progressively
more audio: `0.1s → 0.3s → 1s → 2.5s → 6s → 15s`, six slots, then the reveal.

Paste a Spotify or Deezer playlist link, or pick artists. No login, no account,
no credentials.

```bash
npm install
npm run dev          # then open http://127.0.0.1:3000  (see "127.0.0.1, not localhost")
```

Nothing needs to be configured to play. Deezer's public API requires no credentials.

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server |
| `npm run smoke` | Verifies every third-party API assumption and prints a pass/fail table |
| `npm test` | Unit tests: matcher, pool shaping, seeding, the round projection, stats, and input validation |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint |

---

## Two findings that changed the design

Both came out of `npm run smoke`, which exists specifically to check assumptions
against the live APIs before any code depends on them. Run it first if anything
misbehaves.

### 1. Deezer preview URLs expire in 15 minutes

They are HMAC-signed, re-signed on every API call, and return **403** once stale.

The original design cached `{ previewUrl, tier }` for 30 days and stored
`previewUrl` in round state under a 2-hour TTL. Both would have broken: any round
lasting longer than 15 minutes would 403 on replay, and every cached URL would be
dead long before its cache entry expired.

So the resolution cache stores an **audio identity** — `{ tier, provider, deezerId }` —
and the URL is minted at stream time in `mintPreviewUrl()`. iTunes preview URLs are
unsigned and stable, so those are stored directly.

### 2. Spotify's Web API is closed to this app — so Spotify playlists don't use it

Every Spotify Web API endpoint returns:

> `403 — Active premium subscription required for the owner of the app.`

This is not the app being in development mode, and not a scope problem. Spotify now
requires **the account that owns the app** to hold an active Premium subscription
before client-credentials requests to *any* Web API endpoint will succeed — search,
artists, albums, tracks, playlists, all of it. The token request itself still
succeeds, which makes it easy to misdiagnose as bad credentials.

**Spotify playlists therefore come in through the public embed page instead.**
`open.spotify.com/embed/playlist/{id}` ships a `__NEXT_DATA__` JSON blob carrying
the playlist name, cover art, and up to 100 tracks — each with title, artist,
duration, and an **unsigned `p.scdn.co` preview MP3**. No credentials, no token, no
Premium. All of it is isolated in `src/lib/spotify-embed.ts`.

Three consequences worth knowing:

- **100-track ceiling.** The embed payload stops at 100 and `offset`/`limit` are
  accepted but ignored, so there is no pagination behind it. The app says so on the
  pool screen rather than pretending the pool is the whole playlist.
- **Editorial playlists work.** Today's Top Hits, All Out 80s, and the rest are
  readable here even though the Web API refuses them outright. The landing screen's
  examples use them.
- **Previews are unsigned**, unlike Deezer's — no expiry, no HMAC — so tier 0 stores
  the URL directly rather than re-minting it. `npm run smoke` assertion 8b watches
  for that changing.

This is an undocumented endpoint, in the same risk class as Deezer's `/track/isrc:`.
It is confined to one module so a change upstream breaks one file and surfaces as a
typed error, and `npm run smoke` assertions 8/8b/8c verify its shape against the
live page.

Deezer remains the source for artist mode and Deezer playlist links.

---

## Setting up Spotify

**Nothing to set up.** Spotify playlist links work out of the box through the embed
path described above. `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` are optional and
currently buy nothing, since the Web API 403s regardless.

If Premium is ever activated on the account that owns the app, the Web API path
becomes available again: `npm run smoke` will start clearing assertions 2, 5, and 6,
and swapping `buildSpotifyPlaylist()` in `src/lib/pool.ts` back to
`fetchPlaylistMeta`/`fetchPlaylistTracks` restores 500-track pools and real ISRCs.
That code is kept intact for exactly that reason.

The rest of this section only matters if you go down that road.

### Redirect URI: `127.0.0.1`, not `localhost`

Register the redirect URI as `http://127.0.0.1:3000/api/auth/callback`. Spotify
stopped accepting the hostname `localhost`, and a `localhost` value fails with a
confusing redirect-URI-mismatch error rather than a clear one.

### 127.0.0.1, not localhost — in the browser too

**Browse to `http://127.0.0.1:3000`, not `http://localhost:3000`.** They are the same
machine but different hostnames. Starting an auth flow from `localhost` lands the
callback on a different host than the registered URI, and the token exchange fails in
a way that looks like broken credentials. `npm run dev` passes `-H 127.0.0.1` for this
reason — without it Next binds `0.0.0.0`, which both exposes the dev server on the
local network and lets you browse to the wrong hostname. `SPOTIFY_REDIRECT_URI` is read
from a fixed config constant (`src/lib/config.server.ts`), never derived from the
incoming request URL.

### Spotify-owned playlists and the Web API

Apps cannot read Spotify's own editorial or algorithmic playlists through the Web
API — Today's Top Hits, Discover Weekly, Release Radar, artist radio all 404. The
`fetchPlaylistMeta` code detects the case (ids beginning `37i9dQZF`) and says so
specifically rather than reporting a generic error.

This restriction **does not apply to the embed path the app actually uses**, which
reads editorial playlists fine. It only becomes relevant if you switch back to the
Web API.

---

## Storage: in-memory mode is dev-only

Without `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`, the KV falls back to an
in-process `Map` so local dev works with zero setup.

**Do not deploy that way.** Each serverless instance gets its own `Map`, so a round
created on one instance is invisible to the next request — rounds appear to vanish at
random, and daily-mode snapshots stop being shared. Set the Upstash variables in
production.

---

## How it works

### Audio

The Spotify *Web API* cannot supply audio: `preview_url` was removed for apps
registered after November 2024, and the Web Playback SDK needs a Premium listener and
runs only in the browser. The **embed page still carries previews**, though, which is
what tier 0 uses for Spotify pools. Deezer supplies the rest, via a 30-second preview
MP3.

`resolveAudio()` in `src/lib/resolve.ts` is the single choke point, with five tiers:

| Tier | Source | Guard |
| --- | --- | --- |
| 0 | The pool carried its own audio — a Spotify embed `p.scdn.co` preview | None needed: it *is* the listed track |
| 1 | A Deezer-native pool track (its `deezerId` is already known), or Deezer by ISRC — `GET /track/isrc:{isrc}` | None needed: identity resolution, not search |
| 2 | Deezer keyword search | Fuzzy matcher |
| 3 | iTunes Search API | Fuzzy matcher |
| 4 | Unplayable, cached as such | — |

Tiers 0 and 1 are identity, not search. Tier 0 is the preview attached to the very
track the playlist listed; tier 1 is either a Deezer track id the pool already knew
or a lookup by ISRC — and karaoke versions, tribute recordings, and "originally
performed by" covers all carry *different* ISRCs, so they cannot come back.

Tier 0 is what makes Spotify pools work at all: the embed carries no ISRC, so without
it every Spotify track would fall through to the fuzzy tiers. Together with the
Deezer-native half of tier 1, it is why both Spotify and Deezer pools start rounds in
~10ms — no resolution happens.

A tier-4 verdict is cached for 30 days, but only when it reflects the catalogue rather
than the weather: a transient network, quota, or iTunes failure leaves the verdict
uncached, because marking a playable track dead would desync daily mode.

Tiers 2 and 3 return search results, so they are guarded by `src/lib/match.ts` —
independent title and artist thresholds, a karaoke/tribute blocklist run against the
*raw* strings, and a ±15% duration check.

The `/track/isrc:` endpoint is undocumented. It is isolated behind `resolveAudio()` so
a change upstream breaks one module rather than the app.

### Playback

`<audio>` plus `setTimeout` cannot play a 100ms fragment — timer jitter is comparable
to the clip length. `src/lib/audio.ts` fetches the preview through the app's own proxy
(which also solves CORS, since neither CDN sends permissive headers), decodes once per
round with `decodeAudioData`, and schedules on the audio clock with
`source.start(when, offset, duration)`. A `GainNode` applies a ~5ms fade at each end;
without it every fragment clicks audibly, which is genuinely unpleasant at 0.1s.

Previews do not necessarily start at 0:00 of the song — they frequently begin partway
in. Consistent and fine for gameplay, but the fragment is not "the start of the song".

### Rounds are server-authoritative

The client never holds the answer and never decides correctness.

- Round state lives in the KV under `round:{uuid}` with a 2h TTL.
- `POST /api/round` returns `{ roundId, stage, unlockedMs }` only.
- `GET /api/audio/{roundId}` is opaque and round-scoped — no track name, no CDN path.
- `POST /api/round/{id}/guess` compares server-side and returns the track only on
  win or loss.

The candidate pool does go to the client, because the autocomplete needs it — but
that is the whole playlist, not the answer.

### Lazy resolution

A 300-track playlist is 300 ISRC lookups, ~30s under Deezer's rate limit. A round
needs exactly one resolved track, so pool building fetches metadata only, and round
start walks a **seeded permutation** taking the first track that resolves.

That walk is ordered, not a random-retry loop, and the distinction is what makes daily
mode work: with a fixed seed, if the first candidate is unplayable, a retry loop would
let two players with different cache states fall through to *different* songs. Daily
mode additionally permutes over an immutable `daily:{poolId}:{date}` snapshot, so
editing the underlying playlist mid-day cannot shift the answer.

---

## What is not built

- **Premium mode (§5) is cut.** It is unbuildable here — the Web API 403s — and it was
  the most likely cut regardless: the Web Playback SDK runs in the browser and takes a
  track URI as input, so the client necessarily knows the answer. That is inherent to
  the SDK, not fixable with a proxy, and directly contradicts the anti-spoiler
  guarantee. The spec allows cutting it outright, so it is cut rather than half-built.
- **Spotify playlist ingest via the Web API** is written but blocked upstream. The
  embed path covers it — see above — at a 100-track ceiling and with no ISRCs.
- No multiplayer, accounts, leaderboards, or monetisation.
- **No audio is downloaded, stored, or re-hosted.** Previews are streamed from their
  origin; the resolved *identity* is cached, never the bytes.

Deezer, Spotify, and Apple Music are attributed in the footer.
