# Engineering notes

Handoff context for anyone (human or agent) picking this up. `CLAUDE.md` is the
original build brief; `README.md` is user-facing setup. This file is the part
that isn't obvious from either — what was verified, what the brief got wrong,
and which things look like bugs but aren't.

Written 2026-08-18; revised 2026-08-30 after a full code review — see "Review
pass" below for what moved and why. All API findings below were confirmed by
execution, not by reading docs. Re-run `npm run smoke` before trusting any of
them.

---

## Status

The game is complete and playable end to end with **no credentials of any kind**.

| Milestone (CLAUDE.md §12) | State |
| --- | --- |
| 0. `scripts/smoke.ts` | Done. Spotify assertions blocked upstream — see below |
| 1. Playlist → metadata pool | Done. Deezer native; Spotify via the embed path |
| 2. `resolveAudio()` tier 1 + cache + limiter | Done |
| 3. Audio proxy + Web Audio fragments | Done, verified at 0.1s with fades |
| 4. Server-authoritative round loop | Done |
| 5. Fallback tiers 2 & 3 + matcher tests | Done, 92 tests across 8 files |
| 6. Artist mode, 3 depths, dedup, incremental | Done via Deezer |
| 7. Deezer-native playlists | Done — this is now the *primary* path |
| 8. Visual design pass | Done |
| 9. Stats, sharing, daily mode | Done |
| 10. Premium mode | **Cut** — see "Deliberately not built" |

---

## Review pass — 2026-08-30

A full review (`code_review.md`, kept alongside this file) and the implementation
of its findings: **36 files modified** (+814/−406) and **13 added** (924 lines,
mostly tests). Tests went 39 → 94.

Nothing about the three headline API findings changed — this was drift,
hardening, and test coverage. The findings themselves are as true as they were
on 2026-08-18.

**Every behavioural claim here was verified against a running dev server**, not
just compiled. `npm run smoke` was *not* re-run — it hits live third-party APIs
and remains the first thing to do if anything looks wrong.

### Bugs fixed

1. **A retried artist-build step 502'd.** `state.byArtist[index] = tracks` writes
   at an arbitrary index, so a skipped step left a **hole**;
   `Array.prototype.map` preserves holes, so `map(l => l ?? [])` did not fill
   them, and `capRoundRobin`'s `for…of` then read `undefined.length`. Both arrays
   are materialised densely by index now — but the obvious fix is a trap, see
   "The one thing the review got wrong" below.

2. **The autocomplete could make a song unguessable.** `rankTracks` stopped
   scanning after 65 candidates, but candidates accumulate in *pool* order and
   are ranked *afterwards* — so a title-prefix match further down the pool was
   never seen and the sort had nothing to promote. Reproduced: on a 200-track
   pool, typing "a" could not reach "Alpha Wolf". The early exit is gone; a full
   500-entry scan is sub-millisecond behind the 120ms debounce.

3. **An iTunes outage poisoned the 30-day negative cache.** `searchItunes`
   collapsed every failure into `[]`, making "iTunes is down" indistinguishable
   from "not in the catalogue", so the tier-4 verdict was cached. It returns an
   `ItunesOutcome` union now and feeds `sawTransientFailure` like the Deezer
   tiers. Narrow today (tiers 0/1 short-circuit almost everything) but it becomes
   a routine path the moment the Spotify Web API gate lifts.

4. **`guessedKey` was shipping to the client.** `toView` passed `round.guesses`
   through wholesale while `client-types.ts` declared only `{ outcome, label }`.
   Harmless in content — it is the player's own guess echoed back — but it made
   that file's stated guarantee false. Now projected field by field.

5. **The reveal bar overflowed at every viewport.** Six widths renormalised to
   exactly 100% plus five 2px gaps, with `shrink-0`. Gaps are subtracted from the
   segments now. The "wraps to two rows" comment was also simply false; there was
   no `flex-wrap`.

6. **"Effects off" flashed on every page load.** The class was applied in an
   effect, i.e. after hydration, so scanlines/vignette/drift/fringing painted for
   one frame and then vanished — the exact flicker the toggle exists to prevent.
   A blocking inline script in `layout.tsx` now stamps it before paint.

7. **`PlayButton` asked the wrong question.** It gated on `player.ready` ("some
   buffer is decoded"), which says nothing about *which* round. See the
   `hasRound` note under "Things that look wrong but are deliberate".

### Hardening

- **Route bodies are validated, not cast** (`lib/validate.ts`). A
  `PoolDescriptor` is an instruction to go and do upstream work:
  `{ kind: 'artists', artistIds: [ …200 ids… ], depth: 'deep' }` previously
  asked a single handler to build a 200-artist discography — the exact thing the
  incremental route exists to avoid. `MAX_ARTISTS` moved to `config.ts` and is
  enforced server-side. An unknown `kind` used to fall through a nested ternary
  into the artist builder and die as a TypeError reported as 502; `buildPool`
  uses an exhaustive `switch` now.
- **Every upstream fetch has a timeout** (`UPSTREAM_TIMEOUT_MS`, and
  `AUDIO_TIMEOUT_MS` for the streaming proxy). This matters more here than
  usual: the limiters hold a concurrency slot for the whole duration of a task,
  so one hung request cost 1 of 8 slots process-wide for the life of the warm
  instance. Same-origin browser fetches are deliberately left alone.
- **`getPool` checks the fallback descriptor hashes to the requested poolId**,
  so a stale client cannot be handed a different pool than it asked for.
- **The Spotify token request is deduped** on the in-flight promise, and the 429
  retry loop re-reads the token each attempt — it can sleep 30s per attempt,
  which is long enough for a cached token to expire mid-loop.

### Honest copy

- **"Trimmed" no longer means "unplayable".** A 100-track playlist with 12
  preview-less tracks used to be reported as *"Trimmed to the first 88 of 100
  tracks."* Nothing was trimmed. `Pool.unplayable` is counted separately and
  `trimmed` now means the cap actually cut the list short. Verified live on
  "Rock Essentials": *"12 of 100 tracks have no preview available."*
- **Two new error codes**, `no-artists` and `build-out-of-sequence`. Reusing
  `bad-input` for artist-build failures told the player *"NOT A PLAYLIST LINK —
  paste a Spotify or Deezer playlist link"*, which is nonsense from the artist
  picker.
- Landing-page examples show the **service**, not a hard-coded track count that
  drifts as the playlists are edited.

### Structural

- `toView` extracted to `lib/round-view.ts` and now returns `ClientRound`
  directly — `RoundView` is deleted. The wire contract has one definition, and a
  widening is a compile error. See "The one function that must not leak".
- `config.ts` split; env reads live in `config.server.ts` behind `server-only`,
  so they no longer inline into the client bundle.
- `toClientPool` in `pool.ts` — the pool-side counterpart to `toView`. The two
  routes that return a pool had three different wordings of the same warning
  between them.
- `guess`/`skip` in the store collapse to one `move()`; `finishIfOver` uses
  `trackKey()` instead of a hand-rolled template.
- `RoundResult`'s duplicated playback logic → one `playFull` callback;
  `FULL_PREVIEW_MS` replaces `30_000` hard-coded in three places.
- `app/error.tsx` and `app/not-found.tsx` — every *expected* failure had typed
  copy and the unexpected one dropped the player onto Next's default page.
- Open Graph / Twitter metadata: the game's end state is a COPY SCORE button, so
  shared links are a core path.
- Cross-tab `storage` sync for `stats.ts` and `prefs.ts`.
- Two measured hot paths: `isQualifier` compiled 24 regexes per call (2500 per
  500-track dedupe pass), and `TokenBucket.drain` fanned out a poll timer per
  queued caller. Both now compile/allocate once. See landmines.

### Dead code removed

`peekAudio`, `usingMemoryKv`, `isQuotaError`, `audioLoading`/`audioError` in the
store, `RoundState.offsetMs` and `PlayButton`'s `offsetMs` prop, `GuessRow`'s
unused `disabled` prop, the `playlist-too-short` error code, and the re-exports
from `pool.ts` and `resolve.ts` that nothing imported.

Several carried docstrings asserting a use that did not exist — `peekAudio`
claimed round selection consulted it; `usingMemoryKv` claimed the UI reported
in-memory mode. Those comments were the real cost.

`fetchPlaylistMeta`/`fetchPlaylistTracks`/`fetchArtist` in `spotify.ts` and
`SPOTIFY_REDIRECT_URI` are **kept** — unreachable but deliberate, now with
comments saying so and warning that nothing will tell you if they rot.

### The one thing the review got wrong

The review's fix for bug 1 was to range-check `index`. That stops the crash but
is **not sufficient**, which only showed up when the route was actually exercised:
a first request with `index: 2` was accepted (2 is in range for 3 artists) and
returned **HTTP 200 with a one-artist pool named "Queen, D, E"**. A silent wrong
answer is worse than the 502 it replaced.

Steps must be *sequenced*, not merely in range: step N is refused unless 0..N-1
are present in the build state. A genuine retry still works, which is what the
route's docstring promises.

Worth internalising: range-checking an index into a structure that is being
*accumulated* is not the same as validating the accumulation's state.

### Verified end to end after the changes

| Check | Result |
| --- | --- |
| Deezer pool build | "Rock Essentials", 88 tracks, honest unplayable warning |
| Spotify embed pool build | "All Out 80s", 100 tracks, tier-0 audio at 360565 bytes |
| Round create / guess / skip | correct stage ladder, no `guessedKey` on the wire |
| Win path | `status: won`, track revealed, `fullMs` from config |
| **Daily determinism** | two independent rounds on one pool → both "Back In Black" |
| Reveal | `previewUrl` absent on both won and lost |
| Audio proxy | 200, 479827 bytes, `audio/mpeg`, `private, no-store` |
| Validation | out-of-sequence / oversized / unknown-kind all 400 with fitting copy |
| Pages | `/`, `/play`, `/artists`, `/stats` → 200; `/nope` → 404 |
| typecheck / lint / test / build | clean, clean, 94 passing, compiles |

---

## The two findings that changed the design

### 1. Deezer preview URLs expire in ~15 minutes

Verified: the URL carries `hdnea=exp=<unix>` and an HMAC. It is **re-signed on
every API call**, and a stale signature returns **403**.

```
deezer preview exp in 15.0 minutes
tampered/expired URL -> 403
preview URL identical across calls: false
path identical (only signature differs): true
```

CLAUDE.md §4 says to cache `{ previewUrl, tier }` for ~30 days, and §6 puts
`previewUrl` in round state under a 2h TTL. **Both would ship a broken game** —
any round open longer than 15 minutes 403s on replay, and every cached URL is
dead long before its entry expires.

What the code does instead:

- The 30-day cache stores an **identity**: `AudioIdentity` in `src/lib/types.ts`
  = `{ tier, provider: 'deezer', deezerId }`.
- `mintPreviewUrl()` in `src/lib/resolve.ts` turns that into a live URL at stream
  time, memoised for only 10 minutes (`TTL.previewUrl`).
- `/api/audio/[roundId]` calls it per request.

**Do not "optimise" this by caching the URL.** It will appear to work for
fifteen minutes and then fail in a way that looks like a Deezer outage.

iTunes preview URLs are unsigned and stable, so tier 3 stores the URL directly.
That asymmetry is deliberate.

### 2. Spotify's Web API is closed to this app key — routed around, not blocked

**Update (2026-08-18, second pass): Spotify playlists now work.** The Web API is
still closed exactly as described below, but it is no longer on the critical
path. `src/lib/spotify-embed.ts` reads playlists from the public embed page,
which is not gated at all. Read the rest of this section for the gate itself,
then "The embed path" below for what replaced it.


Every endpoint — search, artists, albums, tracks, playlists, browse — returns:

```
403  Active premium subscription required for the owner of the app.
     When the subscription status changes, it can take some time to propagate.
```

This is **not** dev-mode, **not** a scope problem, and **not** the `fields`-mask
risk the brief flagged as most likely to be wrong. Spotify now gates all
client-credentials Web API access on the account that *owns the app* holding an
active Premium subscription. The token request itself still succeeds, which makes
this easy to misdiagnose — `assertion 1` passes and everything after it fails.

Consequence: assertions 2, 5, and 6 in `smoke.ts` **cannot be cleared** with the
current credentials, including the tier-1 ISRC coverage number that the brief
calls "the number that tells you whether this design works."

The user chose "Deezer-primary now, Spotify later". So:

- Deezer is the primary and only working source. It needs no credentials and
  covers everything: playlists, artist search, top tracks, album tracks.
- `src/lib/spotify.ts` is complete, wired behind the same `PoolDescriptor` union,
  and left in place. Nothing needs rearchitecting if Premium is activated —
  `npm run smoke` will start clearing 2/5/6 and Spotify links will resolve
  through `descriptorFromInput()` in `src/app/api/pool/route.ts`.
- The landing input asks for "a Spotify or Deezer playlist link" — both genuinely
  work, Spotify's via the embed path below rather than the Web API.

**Deezer-native pools skip audio resolution entirely** — their tracks arrive with
`preview` already populated, so `resolveUncached()` short-circuits on
`track.deezerId`. That is why rounds start in ~10ms rather than needing the lazy
walk.

### The embed path

`open.spotify.com/embed/playlist/{id}` returns HTML containing a
`__NEXT_DATA__` script tag. `props.pageProps.state.data.entity` holds:

```
name, coverArt.sources[0].url,
trackList[]: { uri, title, subtitle, duration (ms), audioPreview.url }
```

Verified live (smoke assertions 8, 8b, 8c):

| Fact | Evidence |
| --- | --- |
| No credentials needed | Works with no token, no cookie |
| Preview coverage | "All Out 80s": 100/100 tracks carry `audioPreview.url` |
| Previews are **unsigned** | No `exp=`/`hdnea`/`token=`; 200, `audio/mpeg`, ID3 tag |
| Hard cap of 100 tracks | Three 100+ playlists all returned exactly 100 |
| No pagination | `?offset=100` and `?limit=200` are accepted and **ignored** — same first track |
| Editorial playlists work | Today's Top Hits and All Out 80s both read fine |

That last row is the surprising one: the Web API's dev-mode 404 on `37i9dQZF…`
playlists does **not** apply here, so the landing screen's examples are editorial
playlists — which §8 of the brief explicitly warned against. That warning is
about the Web API and does not transfer.

Three things this changes:

1. **`AudioIdentity` gained tier 0** — `{ tier: 0, provider: 'spotify', url }`.
   The embed carries no ISRC, so without tier 0 every Spotify track would fall
   through to the tier-2/3 fuzzy matcher. Tier 0 is identity, not search: the
   preview belongs to the exact track the playlist listed, so no guard applies.
2. **Tier 0 stores the URL directly**, like iTunes and unlike Deezer. That is
   safe *only because these URLs are unsigned* — assertion 8b exists to catch it
   if that ever changes. If Spotify starts signing them, tier 0 must switch to
   storing an identity and re-minting, exactly as Deezer does.
3. **`toView()` strips `previewUrl`** from the revealed answer, so no origin CDN
   URL reaches the client even after the round is over.

**A browser user-agent is required.** A default `fetch` UA gets a different
payload back. `BROWSER_UA` in `spotify-embed.ts` is not decoration.

**This is a scrape.** Same risk class as `/track/isrc:`, and every assumption
about the page shape lives in that one file, surfacing as a typed `upstream`
error rather than a crash if the blob moves. Do not spread the parsing around.

---

## Architecture map

Server modules are marked `server-only`; importing one into a client component
fails the build loudly, which is intentional.

| File | Responsibility |
| --- | --- |
| `lib/config.ts` | Ladder, caps, TTLs. Single source of truth — `MAX_GUESSES` is derived from `LADDER_MS.length` so they can't drift. Client-safe: it is bundled into the browser |
| `lib/config.server.ts` | The env-derived half (`SPOTIFY_MARKET`, `ITUNES_COUNTRY`, `SPOTIFY_REDIRECT_URI`), behind `server-only` so `process.env` reads never reach the client bundle |
| `lib/types.ts` | Domain types. `AudioIdentity` is the important one |
| `lib/client-types.ts` | Exactly what crosses the wire. Kept separate so the client's knowledge is auditable at a glance. `toView` returns `ClientRound` directly, so a widening here is a compile error rather than a silent leak |
| `lib/validate.ts` | Runtime guards for untrusted route bodies. Pure, no `server-only` |
| `lib/kv.ts` | Upstash Redis or in-process Map. `setIfAbsent` gives daily snapshots NX semantics |
| `lib/limiter.ts` | Module-level token buckets per origin. **Must stay singletons** |
| `lib/deezer.ts` | Deezer client. Every read goes through `deezerGet` |
| `lib/spotify.ts` | Spotify Web API client. Blocked upstream; kept for artist mode and for if the gate lifts |
| `lib/spotify-embed.ts` | How Spotify playlists actually get in. The only place the embed page shape is assumed |
| `lib/itunes.ts` | Tier 3 |
| `lib/resolve.ts` | `resolveAudio()` — the single choke point for audio + `mintPreviewUrl()` |
| `lib/match.ts` | Fuzzy guards for tiers 2/3. Pure |
| `lib/dedupe.ts` | `dedupeTracks`, `capRoundRobin`. Pure, no `server-only`, so tests can reach them |
| `lib/isrc.ts` | `normalizeIsrc` alone — split out purely so tests can import it without `server-only` |
| `lib/seed.ts` | Seeded permutation + `poolIdFor` + UTC date stamp |
| `lib/pool.ts` | Pool build/read/rebuild, daily snapshot |
| `lib/artists.ts` | Artist search and per-artist track collection |
| `lib/round.ts` | Round lifecycle and the seeded walk. Re-exports `toView` |
| `lib/round-view.ts` | `toView()` alone. Pure and free of `server-only` so the no-leak guarantee is unit-testable — see `round-view.test.ts` |
| `lib/audio.ts` | Client Web Audio engine |
| `lib/stats.ts`, `lib/prefs.ts` | localStorage behind `useSyncExternalStore` |
| `store/game.ts` | Zustand client state |

### The one function that must not leak

`toView()` in `lib/round-view.ts` is the **only** place a `RoundState` becomes a
response body. It omits `answer`/`answerKey`/`audio` while in progress, projects
`guesses` field by field so `guessedKey` never ships, and strips `previewUrl`
from the revealed track even after the round is over. If you add a round
endpoint, project through `toView()` — do not serialise `RoundState`.

It lives in its own module, free of `server-only`, purely so this can be
asserted: `round-view.test.ts` checks the serialised body for the title, artist,
ISRC, track key, and CDN URL. Leaving it in `round.ts` made that untestable,
because `server-only` throws under plain Node.

---

## Verified API facts

Re-verify with `npm run smoke` rather than trusting this table.

| Fact | Evidence |
| --- | --- |
| Deezer `/track/isrc:{ISRC}` resolves and returns a preview | `USQX91300105` → "Instant Crush", preview present |
| Deezer reports errors as **HTTP 200** + `{"error":{...}}` | Bad ISRC → `200`, `{"type":"DataException","code":800}` |
| Deezer `duration` is **seconds** | "Back In Black" → `253` |
| Deezer preview is a 30s ~480KB MP3 with an ID3 tag | `479827` bytes, `audio/mpeg` |
| Deezer preview URL expiry | 15 min, 403 when stale |
| iTunes preview URLs are unsigned/stable, served as m4a | `206`, `audio/x-m4p`, no `exp=` |
| A real Deezer playlist is ~88% playable | "Rock Essentials": 88/100 carry a preview |
| Every Spotify **Web API** endpoint 403s | See above |
| The Spotify **embed** page is not gated | 100/100 tracks with unsigned previews — see "The embed path" |

The Deezer error envelope is why `deezerGet` exists. `response.ok` alone treats
every miss as success **and every quota rejection as a valid track** — quota
exhaustion arrives as the same envelope with `code: 4`. `isTransient()` in
`resolve.ts` keys on `code !== 800` to decide whether a tier-4 verdict is safe to
cache; see "negative caching" below.

---

## Bugs found during the build — regression risks

These were all found by tests or real data, not by reading code. If you refactor
the relevant area, keep the test.

1. **Non-Latin titles normalised to `''`.** `[^a-z0-9\s]` deleted Japanese,
   Cyrillic, and CJK wholesale — and `similarity('', '')` returns `1.0`, so the
   matcher would accept an arbitrary wrong song for any non-Latin catalogue.
   Fixed with `[^\p{L}\p{N}\s]/gu` plus an explicit empty-title reject in
   `matches()`. Test: *"handles non-Latin titles without collapsing them"*.

2. **Artist search buried famous artists.** Deezer's relevance order returns four
   ~100-fan artists named "Queen" before the real one (12.7M fans, 6th). Artist
   mode was effectively unusable. `searchArtists` now over-fetches 25 and sorts
   by `nb_fan`. No automated test — it depends on live data.

3. **Duplicate titles survived Deep dedup.** Queen's discography reaches the
   Freddie Mercury Tribute Concert (credited *George Michael*) and the
   predecessor band *Smile*, so artist+title keying kept both. Within a
   single-artist pool the credited artist varies while the pool is still "this
   artist", so `dedupeTracks(tracks, 'title')` is used there and
   `'artist-title'` everywhere else. Test:
   *"collapses one artist's pool on title alone"*.

4. **Starting a new game resumed the finished round.** `resumeRound()` adopted
   any stored round from `sessionStorage`, so finishing a daily and then starting
   a set landed on the stale result screen and set-of-5 never began. It now only
   adopts an *in-progress* round whose mode and pool match.

5. **Spotify's premium-gate 403 body is not JSON.** `res.json()` threw and the
   one message explaining the failure was swallowed, leaving `403 ... {}`. Read
   `res.text()` first, then attempt `JSON.parse`.

6. **`recordResult` mutated the cached stats object.** Under
   `useSyncExternalStore` the snapshot is compared by reference, so the stats
   screen would never re-render. It returns a new object now. Pinned by
   `stats.test.ts`: *"returns a NEW object rather than mutating the cached
   snapshot"*.

The 2026-08-30 review added four more, all now covered by tests — the sparse
`byArtist` crash (`dedupe.test.ts`), the autocomplete early exit, the iTunes
negative-cache hole, and `guessedKey` on the wire (`round-view.test.ts`). See
"Review pass" for the detail.

---

## Things that look wrong but are deliberate

- **`bytes: 0` after `decodeAudioData`.** It detaches the ArrayBuffer. The
  `seconds: 29.99` in the same reading is the real proof of decoding.
- **`normalizeIsrc` lives alone in `lib/isrc.ts`.** Only because `resolve.ts` is
  `server-only` and neither the test nor `smoke.ts` could import it. Both import
  it from there now, so `smoke.ts` assertion 6 exercises the real normaliser
  rather than a copy that can drift. Don't merge it back, and don't reintroduce
  a local copy in the script.
- **`remix` / `acoustic` / `demo` / `instrumental` are NOT in `SUFFIX_KEYWORDS`.**
  They denote a different *recording*; stripping them would let the tier-2/3
  matcher accept a remix as the original. `live` **is** stripped, because the
  brief explicitly lists `(Live at Wembley)`. `instrumental version` sits on the
  blocklist instead.
- **The blocklist runs on RAW strings, before normalisation.** `(Karaoke Version)`
  is a parenthetical qualifier and gets stripped, so checking normalised text
  would let it through with a perfect title score. Test covers this.
- **`artistSimilarity('P!nk','Pink')` is exactly 0.75**, the threshold. `p nk` is
  genuinely one edit from `pink`. It passes; the test asserts
  `>= ARTIST_THRESHOLD` rather than a prettier number.
- **Negative (tier-4) caching is conditional.** A transient network or quota
  failure must not mark a playable track unplayable for 30 days — in daily mode
  that desyncs players, since the seeded walk would skip it for some and not
  others. `resolveUncached` returns `{ identity, cacheable }`.
  **All three search tiers must feed `sawTransientFailure`.** `searchItunes`
  originally returned `[]` for every failure mode, which made "iTunes is down"
  indistinguishable from "not in the catalogue" and cached the resulting tier-4
  verdict for 30 days. It returns an `ItunesOutcome` union now. Any new tier
  must report its failures the same way, or it reopens the same hole.
- **The attempt budget counts candidates *walked*, not network calls.** That's
  what makes a warm cache and a cold cache traverse the same prefix, which daily
  determinism depends on.
- **`PlayButton` is mounted with `key={round.roundId}`.** That's the state reset;
  there is deliberately no `useEffect` doing it, because the ESLint rule
  `react-hooks/set-state-in-effect` (React 19) rejects that pattern.
- **`FragmentPlayer.hasRound(roundId)`, not a bare `ready` flag.** "Some buffer
  is decoded" says nothing about *which* round it belongs to, so gating on it
  meant correctness depended on `startRound` having called `reset()` —
  `resumeRound` doesn't. Ask the question you actually mean.
- **The autocomplete scans the whole pool on every keystroke.** There used to be
  an early exit after 65 candidates; it broke ranking, because candidates
  accumulate in pool order but are sorted afterwards, so a title-prefix match
  further down was never seen and a song in the pool could be unguessable. The
  full scan is sub-millisecond behind the 120ms debounce. Don't re-add it.
- **`RoundResult`'s `playingFull` initialises to `true`.** The reveal auto-plays
  on mount, so the effect only ever clears it — same lint rule.

---

## Deliberately not built

**Premium mode (§5) is cut, not deferred.** Two independent reasons:

1. Unbuildable here — the Web API 403s, so it can't even be tested.
2. It is fundamentally incompatible with the anti-spoiler guarantee. The Web
   Playback SDK runs in the browser and takes a track URI as input, so the client
   necessarily knows the answer. No proxy fixes that. §5 says cutting it outright
   is a legitimate outcome, so it was cut rather than half-built.

There is no PKCE flow, no `/api/auth/callback`, and no SDK loading. `.env.example`
still documents `SPOTIFY_REDIRECT_URI` and the README still explains the
`127.0.0.1`-not-`localhost` trap, because both become relevant the moment anyone
revisits this.

**Known accepted limitation:** `/api/audio/[roundId]` serves the *full 30s*
preview, per §4's "decode once per round" design. The answer's identity never
reaches the client, but a determined player can listen to the whole clip from the
Network tab. Serving only the unlocked slice would mean re-fetching and
re-decoding per stage, and MP3 isn't cleanly seekable at arbitrary byte offsets.
Documented in the README rather than papered over.

---

## Verifying changes

```bash
npm run smoke      # third-party assumptions — run FIRST when anything is odd
npm test           # 92 tests: matcher, dedup, isrc, seed, round-view, share, stats, validate
npm run typecheck
npm run lint
npx next build
```

Browser driving used Playwright installed in the scratchpad, not in the project
(deliberately — it's a heavy dep the brief didn't ask for). The scripts live in
the session scratchpad and are disposable; recreate as needed:

```js
// pattern that worked
const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required','--mute-audio'] });
```

Headless Chromium decodes audio fine with no output device.

Useful trick for testing the **win** path, which otherwise needs the answer:
create a `daily` round over the API, lose it with six junk guesses to learn the
answer, then start a second daily round on the same pool — determinism guarantees
the same song, so you can guess it correctly. This tests determinism and the win
path at once.

`trackKey: "dz:0"` is a reliable always-wrong guess.

### Measured results (2026-08-18, dev server, warm)

- Round start on a 200-track pool: **7–10ms** (brief's criterion: <2s)
- 4 concurrent pools built: 786ms, no failures
- 4 concurrent rounds: 14ms, zero rate-limit failures
- Queen Deep pool: 249 tracks in ~9.5s, **0 duplicate titles**
- Contrast: `phosphor` 10.91/9.48, `phosphor-dim` 7.28/6.33, `cyan` 12.53/10.88,
  `magenta` 6.08/5.28 (void/bezel). `phosphor-ghost` is 2.95 and carries no text.

Note `text-phosphor-dim/60` and `/40` **fail AA** (3.2 and 2.0) — they were used
for placeholders and were raised to full `phosphor-dim`. `/80` passes at 4.51 on
bezel, which is the floor. Don't add new sub-80% text opacities without
re-running the check.

### Re-measured 2026-08-30 (dev server, warm)

Two of the numbers above were re-checked after the review pass and still hold:

- "Rock Essentials" is **88/100 playable** — unchanged, and now reported to the
  player as 12 missing previews rather than as a trim.
- The Deezer preview proxy still returns **479827 bytes** of `audio/mpeg`; the
  Spotify embed tier-0 preview returns 360565.

Measured for the first time:

- `isQualifier` compiled **2500 RegExps per 500-track dedupe pass** before being
  hoisted to module scope.
- `TokenBucket` scheduled **1375 timers, 63 concurrently pending**, for 40 queued
  tasks at the `deezerLimiter`'s shape before the single-handle guard.

---

## If you pick this up next

Highest-value work, roughly in order:

1. **Re-run `npm run smoke`.** All three headline findings are external and could
   change without notice — the Spotify Web API gate, the Deezer URL expiry, and
   now the embed page shape (assertions 8/8b/8c). The embed is a scrape, so it is
   the most likely of the three to break.
2. If Spotify access is restored, assertion 2 still has never been verified: the
   nested `external_ids(isrc)` fields mask is untested against the live API. The
   ingest code already self-verifies at runtime and falls back to the unmasked
   payload (`ISRC_COVERAGE_FLOOR` in `spotify.ts`), but that fallback has never
   actually fired against real data.
3. **Set-of-5 and daily are reachable only from the landing screen's mode
   buttons.** There's no way to share a daily link that pre-loads a pool; a
   `?pool=` query param on `/` would be a small, high-value addition.
4. The `recentKeys` exclusion lives in client state, so it resets on reload.
   Moving it to `sessionStorage` would make endless mode repeat less.
5. No E2E tests are committed. The unit tests cover the pure modules — matcher,
   pool shaping, seeding, the round projection, share text, stats, and route
   input validation. Everything touching I/O was verified by hand-driven
   Playwright, because `server-only` keeps those modules out of vitest by
   design.
6. `capRoundRobin` is only exercised when a pool exceeds 500 tracks, which needs
   several prolific artists. It has unit tests but has never run against a real
   over-cap pool.

### Knowingly left undone by the 2026-08-30 pass

Not oversights — judgement calls, recorded so they don't get rediscovered as
bugs. `code_review.md` has the full reasoning.

- **`applyMove` is still a read-modify-write with no CAS.** Two moves submitted
  in parallel on one round both read stage N and both write N+1, so the later
  write wins and a move is silently dropped. It can only ever cost the player a
  guess, never grant one, so it is documented in the function rather than
  locked. Fixing it properly means a `version` field on `RoundState` and a
  compare-and-set write.
- **`GuessRow` no longer takes a `disabled` prop.** Arguably it should be
  disabled between submitting a guess and the response arriving, but there is no
  in-flight state to drive that and inventing one was beyond the review's scope.
  Deleted rather than left dangling.
- **No dev-mode banner for in-memory KV.** `usingMemoryKv` was deleted rather
  than wired up; a banner is a feature, not a cleanup. The "don't deploy without
  Upstash" landmine still stands and is now the only warning.
- **`next.config.ts` still has no `images` config.** Art hostnames vary per
  track and region, so `remotePatterns` would render a broken image for any host
  not enumerated — worse than the plain `<img>` tags. The reasoning is in the
  config file so the next reader doesn't re-litigate it.

### Landmines

- Don't make the rate limiters per-request. Two simultaneous players would each
  spend the full budget. (They're per warm serverless instance already, which is
  why the configured rates leave headroom under Deezer's ~50/5s ceiling.)
- Don't drop the single `timer` handle in `TokenBucket.drain()`. `drain` is
  called from `run`, from each completion's `finally`, and from its own timer,
  so without the guard every queued caller starts its own 15ms poll loop —
  measured at 1375 timers and 63 concurrently pending for 40 queued tasks.
- Don't relax the incremental build's **sequencing** check to a bare range
  check. `byArtist[index]` at an unreached index leaves a **hole**;
  `Array.prototype.map` preserves holes (so `map(l => l ?? [])` does not fill
  them) and `for…of` yields `undefined`, which used to 502. Range-checking alone
  fixes the crash and replaces it with something worse — a `index: 2` first
  request returns 200 and a one-artist pool named after three. Step N requires
  steps 0..N-1 to be present.
- Don't deploy without Upstash. The in-memory KV gives each instance its own Map;
  rounds vanish at random and daily snapshots stop being shared.
- Don't turn the seeded walk into a random-retry loop. Daily mode's whole promise
  rests on it being an *ordered* walk over an immutable snapshot.
- Don't lift the whole-playlist resolution loop out of `smoke.ts` assertion 6
  into app code. It's the one place that's allowed to do it.
- Don't cache Spotify embed previews as an *identity* to be re-minted. They are
  unsigned; there is nothing to mint. The Deezer rule does not transfer.
- Conversely, don't "simplify" tier 0 by storing Deezer previews as URLs the way
  tier 0 stores Spotify's. Deezer's expire in 15 minutes; Spotify's don't. The
  asymmetry is load-bearing.
- Don't drop `BROWSER_UA` from `spotify-embed.ts`. A default fetch user-agent
  gets a different payload.
- Don't move env reads back into `config.ts`. It is imported by client
  components, so anything there is inlined into the browser bundle;
  `config.server.ts` exists to make that boundary the build's problem rather
  than the reader's.
- Don't drop `-H 127.0.0.1` from the `dev` script. Next binds `0.0.0.0` by
  default (verified in `node_modules/next/dist/docs/…/06-cli/next.md`), which
  both exposes the dev server on the local network and lets you browse to a
  hostname the Spotify callback won't match.
- `AGENTS.md` is regenerated by `next dev`; leave it in diffs rather than
  reverting it.
