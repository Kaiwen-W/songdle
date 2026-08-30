# Engineering notes

Handoff context for anyone (human or agent) picking this up. `CLAUDE.md` is the
original build brief; `README.md` is user-facing setup. This file is the part
that isn't obvious from either — what was verified, what the brief got wrong,
and which things look like bugs but aren't.

Written 2026-08-18. All API findings below were confirmed by execution, not by
reading docs. Re-run `npm run smoke` before trusting any of them.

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
| 5. Fallback tiers 2 & 3 + matcher tests | Done, 39 tests |
| 6. Artist mode, 3 depths, dedup, incremental | Done via Deezer |
| 7. Deezer-native playlists | Done — this is now the *primary* path |
| 8. Visual design pass | Done |
| 9. Stats, sharing, daily mode | Done |
| 10. Premium mode | **Cut** — see "Deliberately not built" |

Not committed. The working tree holds everything.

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
- The landing input says "Deezer playlist link"; Spotify links still parse and
  route, and fail with a typed error rather than a crash.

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
| `lib/config.ts` | Ladder, caps, TTLs. Single source of truth — `MAX_GUESSES` is derived from `LADDER_MS.length` so they can't drift |
| `lib/types.ts` | Domain types. `AudioIdentity` is the important one |
| `lib/client-types.ts` | Exactly what crosses the wire. Kept separate so the client's knowledge is auditable at a glance |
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
| `lib/round.ts` | Round lifecycle, seeded walk, `toView()` projection |
| `lib/audio.ts` | Client Web Audio engine |
| `lib/stats.ts`, `lib/prefs.ts` | localStorage behind `useSyncExternalStore` |
| `store/game.ts` | Zustand client state |

### The one function that must not leak

`toView()` in `lib/round.ts` is the **only** place a `RoundState` becomes a
response body. It omits `answer`/`answerKey`/`audio` while in progress. If you
add a round endpoint, project through `toView()` — do not serialise `RoundState`.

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
   screen would never re-render. It returns a new object now.

---

## Things that look wrong but are deliberate

- **`bytes: 0` after `decodeAudioData`.** It detaches the ArrayBuffer. The
  `seconds: 29.99` in the same reading is the real proof of decoding.
- **`normalizeIsrc` lives alone in `lib/isrc.ts`.** Only because `resolve.ts` is
  `server-only` and the test can't import it. Don't merge it back.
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
- **The attempt budget counts candidates *walked*, not network calls.** That's
  what makes a warm cache and a cold cache traverse the same prefix, which daily
  determinism depends on.
- **`PlayButton` is mounted with `key={round.roundId}`.** That's the state reset;
  there is deliberately no `useEffect` doing it, because the ESLint rule
  `react-hooks/set-state-in-effect` (React 19) rejects that pattern.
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
npm test           # 39 matcher/dedup tests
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
5. No E2E tests are committed. The unit tests cover the matcher and pool shaping;
   everything else was verified by hand-driven Playwright.
6. `capRoundRobin` is only exercised when a pool exceeds 500 tracks, which needs
   several prolific artists. It has unit tests but has never run against a real
   over-cap pool.

### Landmines

- Don't make the rate limiters per-request. Two simultaneous players would each
  spend the full budget. (They're per warm serverless instance already, which is
  why the configured rates leave headroom under Deezer's ~50/5s ceiling.)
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
- `AGENTS.md` is regenerated by `next dev`; leave it in diffs rather than
  reverting it.
