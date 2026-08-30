# Build brief: a Songless-style "guess the song from a fragment" game

Build a web game where the player hears an extremely short fragment of a song (starting at 0.1 seconds) and tries to name it. Wrong guesses and skips unlock progressively more audio. The song pool comes from **a Spotify playlist the player pastes in** (the default and primary entry point), or from **a set of artists the player chooses**.

Reference for mechanics only: `lessgames.com/songless`. Do **not** copy its visual design — see section 9.

---

## 0. Milestone zero: verify the assumptions before writing app code

This spec makes concrete claims about three third-party APIs. They were checked against documentation and developer reports, **not** by executing them. Before building anything, write `scripts/smoke.ts` (runnable with `npx tsx`) that verifies each claim below and prints a pass/fail table. If any assumption fails, fix the approach before continuing — do not build on top of a broken premise, and do not silently work around a failure.

Assertions to verify:

1. Spotify client-credentials token request succeeds.
2. `GET /v1/playlists/{id}/tracks` with `fields=items(track(id,name,artists(name),album(name,images),duration_ms,is_local,type,external_ids(isrc))),next,total` returns a populated `external_ids.isrc` for most items. **The nested `external_ids(isrc)` syntax inside `fields` is the single most likely thing in this spec to be wrong.** If ISRCs come back missing or the request errors, drop `fields` entirely, take the full payload, and note the change.
3. `GET https://api.deezer.com/track/isrc:{ISRC}` returns a track with a non-empty `preview` for a known-good ISRC (e.g. Daft Punk "Instant Crush", `USQX91300105`).
4. A Deezer `preview` URL is fetchable server-side and the bytes decode as MP3.
5. `GET /v1/albums/{id}/tracks` returns objects **without** `external_ids` (confirming the batched follow-up in §4 is needed).
6. Against a real 100-track playlist: report what percentage resolve at each tier. **If tier-1 ISRC coverage is below ~70%, stop and report before proceeding** — the whole architecture assumes it is high.

Print the tier distribution. It is the number that tells you whether this design works.

**Assertion 6 is the only place in this project that resolves a whole playlist.** It is a one-off script and will take ~15 seconds under the rate limiter; that is fine here. The application itself must never do this — see §4, "Resolve lazily". Do not lift this loop into app code.

---

## 1. Audio architecture

**Spotify cannot supply the audio.** It removed `preview_url` for apps registered after November 2024, and its only remaining playback path — the Web Playback SDK — requires each listener to hold a **Premium** subscription and runs only in the browser. There is no server-side way to stream Spotify audio.

**Deezer supplies the audio.** Deezer's public API needs no authentication for catalogue lookups, and track objects carry a `preview` field: a 30-second MP3 on `cdns-preview-*.dzcdn.net`, publicly fetchable. Rate limit is roughly 50 requests per 5 seconds.

**The key move is ISRC matching.** Every commercial recording has a unique International Standard Recording Code. Spotify exposes it as `external_ids.isrc`; Deezer resolves it directly:

```
GET https://api.deezer.com/track/isrc:{ISRC}
```

This is identity resolution, not search. Karaoke versions, tribute recordings, and "originally performed by" covers all carry *different* ISRCs, so they cannot be returned. Do not build a fuzzy matcher as the primary path.

| Concern | Source |
|---|---|
| Playlist contents, artist catalogues, titles, cover art | Spotify Web API (server-side, client credentials) |
| Audio, primary | Deezer `preview` MP3, resolved by ISRC |
| Audio, fallback | Deezer keyword search, then iTunes Search API |
| Audio, optional upgrade | Spotify Web Playback SDK for Premium users |

The app must be **fully playable with no user login**. Premium mode is strictly additive.

### Caveats to design around

`/track/isrc:` is **undocumented**. It has worked for years and is widely used, but it is not contractual. Isolate it behind a single `resolveAudio()` function with the fallback chain behind it, so a change breaks one module rather than the app.

**ISRCs are not perfectly unique in practice.** Some recordings share one across releases, and the endpoint returns a single result. Harmless here — you need one playable copy per song.

**Spotify's Developer Terms restrict combining Spotify content with media from other sources.** The realistic downside for a non-commercial project is app-key revocation, not anything worse, but it is why §3b exists as a fallback path.

---

## 2. Stack

- **Next.js 15+ (App Router), TypeScript, Tailwind CSS**
- Deployed to **Vercel** or equivalent. A server is required: the Spotify client secret must never reach the browser, round state must be server-side (§6), and all third-party calls need central caching and rate limiting.
- Route handlers for every external call. No direct browser → Spotify, browser → Deezer, or browser → iTunes requests.
- **Upstash Redis** (or any KV) for the resolution cache and round state, with an in-memory fallback when no Redis URL is set so local dev works with zero setup. Note in the README that in-memory mode breaks across serverless instances and is dev-only.
- Mark route handlers that touch round state or audio with `export const dynamic = 'force-dynamic'`. Next 15 no longer caches route handlers by default — the Next 14 behaviour that made this essential is gone — so treat it as cheap insurance and an explicit statement of intent rather than a fix for a known bug. Do add it; don't scatter it across handlers that don't need it.
- State: Zustand or React context.
- No database for v1. Player stats live in `localStorage`.

---

## 3. Metadata

### 3a. Spotify — the default path

Server-side **client credentials**:

```
POST https://accounts.spotify.com/api/token
Authorization: Basic base64(CLIENT_ID:CLIENT_SECRET)
Content-Type: application/x-www-form-urlencoded
grant_type=client_credentials
```

Tokens last 3600s. Cache server-side, refresh at ~3300s.

Endpoints:

- `GET /v1/playlists/{id}/tracks` — paginate at `limit=100`, with the `fields` parameter from §0.2.
- `GET /v1/search?type=artist&q={query}&limit=10`
- `GET /v1/artists/{id}/top-tracks?market=GB`
- `GET /v1/artists/{id}/albums?include_groups=album,single&limit=50&market=GB`, then `GET /v1/albums?ids={≤20}`

**Critical gotcha for artist mode:** album track listings return *simplified* track objects with **no `external_ids` field at all**. After collecting track IDs from albums, batch a follow-up `GET /v1/tracks?ids={≤50}` to obtain ISRCs. Miss this and every artist-mode pool silently degrades to fuzzy matching with no error surfacing.

Other Spotify gotchas:

1. **Apps in development mode cannot read Spotify-owned editorial or algorithmic playlists** (Today's Top Hits, Discover Weekly, Release Radar, artist radio). These 404. Detect this case specifically and tell the player to use a user-created playlist.
2. **Playlist input parsing** must accept: full URL with `?si=`, URL without it, `spotify:playlist:{id}`, and a bare 22-character ID.
3. **Filter junk items**: `track` null, `is_local` true, `type !== 'track'` (podcast episodes appear in playlists).
4. **Rate limits** use a rolling ~30s window; on `429`, honour `Retry-After`.
5. **Cap playlist ingestion at 500 tracks.** Some playlists run to 10,000; that is 100 paginated calls and an unusable autocomplete. Above the cap, take the **first** 500 in playlist order rather than a random sample, and tell the player. A random sample would give two people pasting the same link different pools, which breaks daily mode and makes shared scores meaningless.

### 3b. Deezer-native fallback path

Also support pasting a **Deezer** playlist URL. Secondary in the UI — a smaller link beneath the main input, not a co-equal option. It needs no credentials and keeps the pipeline on one service, so it is the escape hatch if Spotify access is ever lost.

- `GET https://api.deezer.com/playlist/{id}` and `/playlist/{id}/tracks` (paginate via `index`/`limit`)
- `GET https://api.deezer.com/search/artist?q={query}`
- `GET https://api.deezer.com/artist/{id}/top?limit=50`
- `GET https://api.deezer.com/artist/{id}/albums` → `/album/{id}/tracks`

Tracks arrive with `preview` already populated, so this path skips resolution entirely.

### Deezer field gotchas

- The preview field is `preview`, not `preview_url`.
- `duration` is in **seconds**, not milliseconds. Normalise on ingest or the duration check in §4 rejects everything.
- **Deezer returns errors as HTTP 200 with an error envelope in the body**, e.g. `{"error":{"type":"DataException","message":"no data","code":800}}`. Checking `response.ok` will treat every miss as a success and every rate-limit rejection as a valid track. **Every Deezer response must be checked for `body.error` before use.** Quota exhaustion arrives the same way, as code 4.
- Track objects carry a `readable` boolean that varies by territory. A false value does not always mean the preview is unavailable — check `preview` directly rather than trusting `readable`.

---

## 4. Audio resolution

One function, `resolveAudio(track) → { previewUrl, tier } | null`, with a four-tier chain. Cache the verdict — **including negative verdicts** — TTL ~30 days. **Namespace the cache key by source** (`audio:sp:{spotifyId}`, `audio:dz:{deezerId}`); Spotify and Deezer IDs are both bare numbers-and-letters and will collide if you key on the raw ID. Never re-resolve a known-unplayable track.

**Tier 1 — Deezer by ISRC.** `GET /track/isrc:{isrc}`. **Normalise the ISRC first** — uppercase it and strip hyphens and spaces. ISRCs are sometimes formatted `US-QX9-13-00105` and the endpoint expects `USQX91300105`. Then check for the error envelope, then check `preview` is non-empty. No further validation needed. Expect this to cover the clear majority of a mainstream playlist.

**Tier 2 — Deezer keyword search.** `GET https://api.deezer.com/search?q=artist:"{artist}" track:"{title}"`

**Tier 3 — iTunes Search API.** `GET https://itunes.apple.com/search?term={title artist}&media=music&entity=song&limit=10&country=GB`. IP rate-limited to roughly 20 requests/minute, which is exactly why it is tier 3.

**Tier 4 —** mark unplayable, cache that fact.

Tiers 2 and 3 return search results rather than identities, so they need guarding:

- Normalise both sides: lowercase, strip diacritics and punctuation, remove parenthetical and dash suffixes (`- Remastered 2011`, `(Live at Wembley)`, `- Radio Edit`, `(Deluxe Edition)`, `feat. …`).
- Score title and artist similarity independently; require both above threshold. Artist similarity is what rejects karaoke.
- Hard-reject results whose artist or album name contains `karaoke`, `tribute`, `made famous by`, `originally performed`, `in the style of`, or `cover version`.
- Reject if duration differs from the source by more than ~15%.

### Resolve lazily — never resolve the whole pool

This is the difference between a game that starts in under a second and one that hangs for a minute.

A 300-track playlist is 300 ISRC lookups. At Deezer's 50-per-5-seconds that is 30 seconds minimum, which risks your host's function timeout (check your plan's current limit — Vercel's defaults have moved around). **You do not need it.** A round needs exactly one resolved track.

- **Pool build** fetches metadata only — titles, artists, ISRCs — in one paginated pass. Fast, and it is all the autocomplete needs.
- **The pool is stored server-side**, not just sent to the client. Key it `pool:{poolId}` where `poolId = hash(source + playlistId | sortedArtistIds + depth)`, **TTL 7 days, refreshed on read**. The server needs it to pick answers (§6), the client needs a copy for the autocomplete, and the hash makes it stable across sessions so daily mode works. Return `poolId` alongside the track list when a pool is built.
- **A pool cache miss must rebuild, not fail.** The client can hold a `poolId` long after the server's copy expires — a tab left open overnight is enough. Store the source descriptor (`{ source, playlistId | artistIds, depth }`) alongside the pool and inside round state, so `POST /api/round` can transparently rebuild an evicted pool instead of returning an error. Without this, the app 500s on exactly the returning players you most want to keep.
- **Round start** walks the pool in a **seeded permutation** (see below) and calls `resolveAudio()` on each candidate in turn, taking the first that resolves. Mark failures unplayable and move on, up to 8 attempts before surfacing an error. This gives you "unplayable tracks are never answers" for free.
- **Prefetch** resolution for 2–3 upcoming candidates in the background so round two starts instantly.
- Track recently-used answers per session and exclude them so the same song doesn't recur within a few rounds. **Endless and set modes only.** Applying this in daily mode would make the answer depend on the individual player's history, which is exactly the determinism the seeded walk exists to protect.

**Selection must be an ordered walk, not random retry.** In endless mode the seed can be random per round. In daily mode the seed is fixed (§7), and this is where a naive `Math.random()` retry loop breaks: if the seeded pick happens to be unplayable, two players hitting different cache states would fall through to *different* songs, and the shared daily puzzle silently stops being shared. Generate a seeded permutation of the pool, walk it in order, take the first track that resolves. Every player then converges on the same answer regardless of when they play or what is cached.

**Daily mode needs a frozen snapshot of the pool.** The seeded permutation is over the pool's contents, so if anyone edits the underlying playlist partway through the day, the permutation shifts and later players get a different answer than earlier ones — the failure is silent and only visible when two people compare share grids. On the first daily round for a given pool and date, write an immutable `daily:{poolId}:{YYYY-MM-DD}` snapshot of the track list and permute over that. Endless and set modes can read the live pool.

**Unplayable tracks stay in the guess autocomplete.** A player who knows the playlist will reasonably try to guess them; silently vanishing entries are confusing.

### Rate limiting

Put a shared token-bucket limiter in front of each origin — roughly 40 requests per 5s for Deezer (leaving headroom under the 50 ceiling), 15/min for iTunes, and respect Spotify's `Retry-After`. Cap concurrency at ~8 per origin. This must be shared across requests, not per-request, or two simultaneous players will trip it.

### Preview offsets

Neither Deezer nor iTunes previews are guaranteed to start at 0:00 — they frequently begin partway in, often near the chorus. Consistent and fine for gameplay, but don't describe the fragment to players as the start of the song.

### Playback timing — use the Web Audio API, not `<audio>`

`<audio>` plus `setTimeout` cannot reliably play a 100ms fragment; timer jitter is comparable to the clip length.

1. Fetch the preview through your own proxy route. This also solves CORS on Deezer's and Apple's CDNs, which will otherwise block `decodeAudioData`.
2. `AudioContext.decodeAudioData()` once per round; cache the `AudioBuffer` in memory. Handles both Deezer MP3 and iTunes m4a.
3. Play with `source.start(when, offset, duration)` — sample-accurate, no timers.
4. Route through a `GainNode` with a ~5ms linear fade in and out. Without it every fragment clicks audibly at both ends, which is genuinely unpleasant at 0.1s.
5. `AudioContext` must be created or resumed inside a user gesture handler — wire it to the first press of the play button.

---

## 5. Optional Premium mode

Behind a "Connect Spotify" button. Never required, and the last thing to build.

- **Authorization Code with PKCE.** Scopes: `streaming`, `user-read-email`, `user-read-private`. Exchange in a route handler; refresh token in an httpOnly cookie.
- **Register the redirect URI as `http://127.0.0.1:3000/...`, not `localhost`.** Spotify stopped accepting `localhost` hostnames and a `localhost` value fails with a confusing redirect-URI mismatch rather than a clear error.
- **The Next.js trap that follows from that:** you must also *browse* to `127.0.0.1:3000`, not `localhost:3000`. If you start the flow from `localhost`, the callback lands on a different host than the registered URI and the token exchange fails. Derive `redirect_uri` from a fixed config constant, never from the incoming request URL, and put this in the README — it produces a bug that looks like broken credentials.
- Load `https://sdk.scdn.co/spotify-player.js`, init on `window.onSpotifyWebPlaybackSDKReady`, capture `device_id` from the `ready` event.
- Fragment playback: `PUT /v1/me/player/play?device_id={id}` with `{ uris, position_ms }`, then pause after the duration.
- **Check `product === 'premium'` on the profile.** A free account authenticates fine then fails silently at playback. Detect and fall back to preview mode with an explanation.

**Be honest about the limitation.** SDK playback goes over the network, so timing has ~±150ms of slop and the 0.1s and 0.3s stages will be inconsistent. Pick one approach and document it: start muted slightly early and unmute at the target offset, or raise Premium's floor to 0.5s and say so in the UI.

**Premium mode is fundamentally incompatible with the anti-spoiler guarantee in §6, and you must not pretend otherwise.** The Web Playback SDK runs in the browser and takes a Spotify track URI as input, so the client necessarily knows the answer. There is no proxy trick that fixes this — it is inherent to the SDK. Resolve it by scope, not by cleverness:

- Premium mode is **single-player practice only**. Disable it for daily mode and for any shared or scored round, where a spoilable answer would corrupt results other people see.
- Say so plainly in the UI when the player connects: one line noting that full-track mode reveals the answer to anyone reading the network traffic, so it is disabled for the daily.
- Keep guess validation server-side even in Premium mode. A determined player can already see the answer; there is no reason to also let them fake a win.

If this trade-off seems not worth it, cutting Premium mode entirely is a legitimate outcome. It is last in the build order for exactly this reason.

What Premium actually buys: full-track access, so fragments can come from a random or chorus-weighted offset, plus complete catalogue coverage.

---

## 6. Server-authoritative rounds

The client must never hold the answer, and must not decide correctness.

- **Round state lives in Redis**, keyed `round:{uuid}` (v4, unguessable), TTL 2h: `{ poolId, answerTrackId, previewUrl, stage, guesses[], status }`. `poolId` is the server-side pool key defined in §4.
- `POST /api/round` with `{ poolId, mode }` → creates a round, returns `{ roundId, stage, unlockedMs }` only.
- `GET /api/round/{roundId}` → returns current state so a mid-round refresh resumes rather than losing progress. Omits the answer while `status` is in-progress; includes the full track once `status` is won or lost, so refreshing on the reveal screen still shows the reveal. Persist `roundId` in `sessionStorage` on the client. If the round has expired, start a fresh one rather than erroring.
- `GET /api/audio/{roundId}` → server reads `previewUrl` from round state and streams the bytes. **The URL must be opaque and round-scoped** — never a URL containing the track name or the origin CDN path.
- `POST /api/round/{roundId}/guess` with `{ trackId }` → server compares, advances stage, returns `{ correct, stage, unlockedMs, track? }`. The track object is returned only on win or loss.
- `POST /api/round/{roundId}/skip` → same shape.

The candidate pool (all titles and artists) does go to the client — the autocomplete needs it — but that is the whole playlist, not the answer. Without this split, the Network tab gives the game away in five seconds and any guess check can be patched out in the console.

---

## 7. Game rules

- **6 guess slots** per song.
- **Reveal ladder**, cumulative seconds: `0.1 → 0.3 → 1 → 2.5 → 6 → 15`. Single config constant.
- All fragments within a round start from the same offset and extend forward, so each stage is a strict superset of the last. The player can replay the unlocked duration freely. (In preview mode that offset is always the start of the 30s clip; in Premium full-track mode it is chosen per round, but is still fixed for the duration of that round.)
- A **wrong guess** or a **skip** each consume one slot and advance the ladder.
- Skipping or guessing wrong on the 6th slot ends the round as a loss.
- **Guesses are constrained to an autocomplete** over the round's pool. No free-text matching, no typo handling. This is what makes the game playable rather than infuriating.
- Autocomplete matches title **and** artist, is diacritic-insensitive, ranks exact prefix matches first, and is debounced.

### Round structures

- **Endless** (default): one song at a time.
- **Set of 5**: cumulative score, summary screen.
- **Daily**: seed with `hash(YYYY-MM-DD + poolId)` so everyone playing the same pool that day gets the same song. This only holds if selection uses the seeded ordered walk from §4 — a random-retry loop breaks it silently. Use UTC for the date so players in different timezones agree, and disable Premium mode for daily rounds (§5).

### End of round

Reveal album art, title, artist, and play the full 30s preview. Then a share card with an emoji grid:

```
Songfrag · playlist "indie sleaze" · 3/6
🟥🟥🟩⬛⬛⬛
```

`⬜` skip, `🟥` wrong, `🟩` correct, `⬛` unused. Copy to clipboard.

---

## 8. Game modes

### Playlist mode — the default

The landing screen is a single prominent input: paste a Spotify playlist link. This is the primary flow and should need no explanation. Beneath it, smaller: an artist-mode link and a "use a Deezer playlist instead" link.

Resolve, build the pool, and show playlist name, cover, and track count before starting. Warn below ~15 tracks — the game degrades badly on small pools because repeats become obvious.

Seed the input with 2–3 example playlist links so a first-time player can start without leaving to find one. **These must be user-created playlists, not Spotify editorial ones** — the dev-mode restriction above means an editorial link would 404 and the app's own examples would be the first thing that breaks.

### Artist mode

Player searches and adds artists (multi-select, up to 10), then picks **pool depth** per game:

- **Hits** — top tracks per artist. One call each, mainstream, forgiving.
- **Albums** — studio album tracks only, no singles or compilations.
- **Deep** — full discography including singles. Slow to build, rewards real fans.

**Cap artist pools at 500 tracks too**, using the same limit as §3a.5. A 10-artist Deep pool is otherwise unbounded — it can reach several thousand tracks, which makes the autocomplete unusable and the Spotify call count enormous. When the cap bites, take tracks round-robin across the selected artists rather than truncating, so a prolific artist doesn't crowd out the others entirely, and tell the player the pool was trimmed.

Describe each depth in one honest line covering difficulty and load time.

**Deduplication is mandatory for Albums and Deep.** Discographies are full of remasters, deluxe reissues, live versions, and radio edits. Normalise titles with the §4 suffix rules, group by normalised title per artist, keep one representative — highest popularity, tie-break earliest release. Without this, a Deep pool for a long-running artist is majority duplicates and the autocomplete is unusable.

**Build Deep pools incrementally.** A 10-artist Deep pool can involve hundreds of Spotify calls plus the batched ISRC follow-up, which will blow past Vercel's serverless function timeout on the hobby tier. Fetch artist-by-artist across separate requests, driven by the client with a visible progress indicator, rather than one long-running handler.

---

## 9. Visual direction: retro arcade / CRT

Layout follows the reference (§10); the *look* must be its own. The brief is a **CRT arcade cabinet**.

Avoid the obvious version. Neon-green-on-black with a scanline overlay is the stock answer and reads as a filter rather than a design. Ground it in how CRTs actually behaved.

### Palette

Build around **amber phosphor** rather than green — less common, warmer, and it makes the accents work.

- `--void: #0A0806` — cabinet black, slightly warm
- `--phosphor: #FFB000` — amber, primary text and active state (≈10.9:1 on void, comfortable)
- `--phosphor-ghost: #7A5400` — decayed phosphor. **≈2.9:1 on void — this fails AA and must never carry text.** Use it only for the burn-in trails on the reveal bar, inactive segment fills, and hairline borders.
- `--phosphor-dim: #C89320` — the readable dim tone, ≈7.3:1. This is what spent guess slots and secondary labels use.
- `--converge-cyan: #00E5D4` — misconvergence fringe and focus ring (≈12.5:1)
- `--converge-magenta: #FF3D9A` — the other fringe, and the error state (≈6.1:1, fine for text)
- `--bezel: #1C1A17` — panel and inactive surface

The two dim tones are deliberately separate. The obvious single-token version leads straight to unreadable spent guess rows, because the colour that *looks* like decayed phosphor is far too dark to read. Verify all text tones with a contrast checker before shipping, and **check each against the surface it actually sits on** — guess slots and panels use `--bezel`, not `--void`, and every ratio drops by roughly 1 point on that lighter surface. Do not adjust by eye.

Use cyan and magenta as **1px offset fringing on large type only**. That is what a misaligned shadow mask looks like, and it is far more specific than adding a glow. Never as fill colours for large areas.

### Typography

- **Display / HUD:** `Silkscreen` (on Google Fonts). Restrict to headings, the timer readout, and button labels — pixel faces are illegible in paragraphs. `Departure Mono` is a stronger choice aesthetically but is **not** on Google Fonts and must be self-hosted from departuremono.com; use it only if you self-host the woff2 properly, otherwise stay with Silkscreen.
- **Body / song titles / autocomplete:** `IBM Plex Mono`. Titles must be readable at a glance under time pressure — not the place for texture.
- Uppercase with wide tracking for HUD only. Song titles keep real casing.

### Signature element

**The reveal bar as a phosphor burn-in meter.** Segments of increasing width matching the ladder proportions. As each unlocks it flares to full white and decays to amber over ~400ms, like phosphor persistence. Previously-lit segments keep a faint ghost. This is the one element that should be elaborate — everything else stays quiet.

### Chrome and motion

- Hard edges, `border-radius: 0` almost everywhere, chunky 3px bevels in the style of an arcade panel.
- Subtle vignette and edge darkening. Restrained — heavy curvature effects wreck legibility.
- Very slow, very low-amplitude brightness flicker on the container. Barely perceptible.
- Copy in arcade register: `INSERT PLAYLIST`, `PRESS TO LISTEN`, `NO MATCH`, `ROUND OVER`. Keep it functional; don't let the theme make the interface harder to use.

### Accessibility floor

- `prefers-reduced-motion` kills flicker, scanlines, and phosphor decay entirely.
- A "reduce effects" toggle independent of the OS setting.
- Everything keyboard-reachable with a visible focus ring — 2px cyan offset outline fits and passes contrast.
- Contrast ratios are given per token in the palette above. `--phosphor-ghost` is decoration-only and must not carry text — the background is already near-black, so darkening it further is not an available fix.
- Responsive to 360px. On mobile, guess slots tighten and the reveal bar wraps to two rows.

---

## 10. Layout and components

1. **Guess slot stack** — six full-width rows. Filled rows show `SKIPPED` or the wrong title, dimmer. Unfilled rows hairline-outlined and empty. Current row subtly highlighted.
2. **Segmented reveal bar** — beneath the stack, widths proportional to the ladder, with a marker labelling the unlocked duration (`0.3 SECONDS`). The signature element.
3. **Play button** — large, circular, centred, high contrast. The primary action; it should read that way instantly. Loading state while the buffer decodes, playing state with a progress sweep.
4. **Guess row** — search input with autocomplete dropdown, `SKIP` button to its right.

Additional screens: landing/pool setup, artist picker with depth choice, round result, set summary, stats (games played, win rate, streak, guess distribution histogram).

Error states need real copy, not a generic failure: private playlist, editorial playlist blocked by dev mode, playlist too short, no playable tracks found, rate limited.

---

## 11. Environment

```
SPOTIFY_CLIENT_ID=
SPOTIFY_CLIENT_SECRET=
SPOTIFY_REDIRECT_URI=http://127.0.0.1:3000/api/auth/callback
UPSTASH_REDIS_REST_URL=     # optional in dev; required in production
UPSTASH_REDIS_REST_TOKEN=
ITUNES_COUNTRY=GB
SPOTIFY_MARKET=GB
```

Deezer needs no credentials.

`README.md` must cover: creating the app at developer.spotify.com/dashboard, registering the loopback redirect URI, **browsing to 127.0.0.1 rather than localhost in dev**, the dev-mode limitation on editorial playlists, and the fact that in-memory cache mode is dev-only.

---

## 12. Build order

Ship each milestone working before the next.

0. `scripts/smoke.ts` from §0. Do not skip this.
1. Spotify playlist resolution → metadata pool, verified against a real playlist.
2. `resolveAudio()` tier 1 only, plus the cache and the rate limiter.
3. Audio proxy route and Web Audio fragment playback, verified at 0.1s with clean fades.
4. Server-authoritative round loop (§6), unstyled UI. **Play it. Tune the ladder before styling anything.**
5. Fallback tiers 2 and 3. **Unit-test the fuzzy matcher against ~20 tricky fixtures** — remasters, features, non-Latin titles, punctuation-heavy artists. It fails silently and ruins the game, so it earns real tests even as a minority path.
6. Artist mode, three depths, dedup, incremental building.
7. Deezer-native playlist fallback.
8. Visual design pass.
9. Stats, sharing, daily mode.
10. Premium mode. Optional and most likely to be cut.

## 13. Acceptance criteria

- Pasting a Spotify playlist link into the landing input produces a playable round with no login.
- A 0.1s fragment is audible, click-free, and replayable.
- Tier-1 ISRC resolution covers the clear majority of a mainstream playlist; the tier distribution is logged.
- No karaoke or tribute recording is ever selected as an answer.
- A round starts in under two seconds on a 300-track playlist (i.e. lazy resolution is genuinely lazy).
- The answer is not visible in the Network tab, and guesses cannot be validated client-side.
- Four people can play different playlists simultaneously without tripping any rate limit.
- A Deep-mode pool for a prolific artist contains no duplicate titles.
- Every Deezer response is checked for the error envelope, not just HTTP status.
- Two browsers hitting daily mode on the same playlist get the same song, including on a cold cache where the first seeded candidate is unplayable.
- Refreshing mid-round resumes at the same stage rather than restarting.
- No text is rendered in `--phosphor-ghost`; all text tones pass AA against `--void` in a contrast checker.
- Keyboard-only playthrough works; `prefers-reduced-motion` removes all animation.

## 14. Out of scope

Multiplayer and lobbies, user accounts, server-side leaderboards, monetisation, and — importantly — **downloading, storing, or re-hosting any audio**. Stream previews from the origin; caching the resolved *URL* is fine, caching the *bytes* is not. Attribute Deezer, Spotify, and Apple Music in the footer.
