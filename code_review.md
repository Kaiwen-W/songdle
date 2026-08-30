# Code review — songdle

Reviewed 2026-08-30 against `main` @ `2fc87aa`. Scope: all of `src/`, `scripts/smoke.ts`,
and config. Read alongside [NOTES.md](NOTES.md), which documents most of the non-obvious
decisions and which I've taken as authoritative on intent.

**Baseline verified before reviewing:**

| Check | Result |
| --- | --- |
| `npm run typecheck` | clean |
| `npm run lint` | clean |
| `npm test` | 39/39 pass |

`npm run smoke` was **not** run — it hits live third-party APIs. NOTES.md rightly flags it
as the first thing to run when anything looks odd.

## Overall

This is unusually well-built for its size. The layering is real, not decorative: `toView()`
as a single projection point, `resolveAudio()` as a single audio choke point, the
`AudioIdentity`-not-URL decision, `client-types.ts` as an auditable wire contract, and pure
modules (`dedupe.ts`, `isrc.ts`, `match.ts`) deliberately kept free of `server-only`. Comments
explain *why* rather than restating the code, and several encode findings that would
otherwise be re-learned the hard way.

The findings below are therefore mostly about **drift** — places where the code no longer
matches its own documented intent, or where an invariant is asserted in prose but not
enforced or tested.

Three things stand out as the highest-value work:

1. Two confirmed bugs (§1.1, §1.2), both reproduced.
2. A hole in a safety mechanism that already exists: tier 3 (iTunes) can't report transient
   failures, so an iTunes outage permanently caches tracks as unplayable — the exact outcome
   `cacheable` was built to prevent (§1.9).
3. The project's two load-bearing invariants — **daily determinism** and **`toView()` never
   leaks the answer** — have *zero* test coverage, and the second is currently *untestable*
   because `round.ts` imports `server-only` (§5).

Everything asserted below was checked against the code; where a claim is behavioural I ran it
(§1.1, §1.2, §4.9, §4.10, §5.2) and the output is quoted inline. Version-specific claims are
checked against the Next 16.3.1 docs in `node_modules`, per [AGENTS.md](AGENTS.md).

---

## 1. Correctness bugs

### 1.1 `combineArtistTracks` crashes on a sparse artist build — reproduced

[src/app/api/pool/artists/route.ts:82-85](src/app/api/pool/artists/route.ts#L82-L85) →
[src/lib/dedupe.ts:63-66](src/lib/dedupe.ts#L63-L66)

The route's own docstring advertises retry-safety:

> Partial results accumulate in the KV under the pool's own id, so a dropped step can simply
> be retried rather than restarting the build.

The code does not support that. `state.byArtist[index] = tracks`
([:66](src/app/api/pool/artists/route.ts#L66)) writes at an arbitrary index, so any skipped
step leaves a **hole** in the array. `Array.prototype.map` preserves holes, so
`state.byArtist.map((l) => l ?? [])` does *not* fill them, and `capRoundRobin`'s
`for (const list of byArtist)` then reads `undefined.length`.

Reproduced:

```
$ node -e "const a=[]; a[0]=['x']; a[2]=['z'];
           for (const l of a.map(x => x ?? [])) l.length"
THREW: Cannot read properties of undefined (reading 'length')
```

Two reachable paths, neither needing a malicious client:

- First request arrives with `index: 2` (a replay, or a client that resumes after a dropped
  response). `index > 0` loads no state, so `byArtist` gets holes at 0 and 1, `done` is
  immediately true, and the final combine throws.
- Steps 0 and 2 succeed, step 1's response is dropped and retried out of order.

The failure surfaces as a generic `502 SERVICE UNAVAILABLE` via
[toErrorResponse](src/lib/errors.ts#L87), giving no hint that the build state is malformed.

Related, same lines: `state.names.filter(Boolean)`
([:84](src/app/api/pool/artists/route.ts#L84)) *compacts* a sparse names array, so names
silently stop corresponding to `byArtist` indices — the pool would be titled after the wrong
artists.

**Fix.** Reject out-of-range or out-of-order indices explicitly, and materialise the array
densely:

```ts
if (!Number.isInteger(index) || index < 0 || index >= artists.length) {
  throw new AppError('bad-input', `index ${index} out of range for ${artists.length} artists`);
}
// …
const byArtist = Array.from({ length: artists.length }, (_, i) => state.byArtist[i] ?? []);
const names    = Array.from({ length: artists.length }, (_, i) => state.names[i] ?? artists[i].name);
```

Belt-and-braces: make `capRoundRobin` tolerate holes with `for (const list of byArtist)` →
`byArtist.filter(Boolean)`, or iterate by index with a guard.

### 1.2 Autocomplete early-exit can make a song unguessable — reproduced

[src/components/GuessRow.tsx:51](src/components/GuessRow.tsx#L51)

```ts
// Cheap early exit: a long pool with a short query would otherwise scan all
// 500 entries on every keystroke.
if (out.length > MAX_SUGGESTIONS * 8) break;
```

The scan collects candidates in **pool order** but the results are ranked *after* the break.
Once 65 low-rank (substring) matches accumulate, scanning stops — so a rank-0 **title-prefix**
match sitting further down the pool is never seen, and the sort has nothing to promote.

Reproduced on a 200-track synthetic pool where `"Alpha Wolf"` sits after 200 tracks
containing the letter `a`:

```
query "a" -> [ 'Song about a thing 0', … 'Song about a thing 7' ]
contains "Alpha Wolf"? false
```

In the game this means a song that *is* in the pool can be unreachable from the guess box —
directly at odds with the module docstring's promise that guesses are constrained to the pool
and that vanishing entries are confusing.

The performance premise is also unfounded. The full scan is ~500 iterations of a few string
comparisons, behind a 120 ms debounce — sub-millisecond. Delete the break.

If a bound is still wanted, count only rank-0 hits (`if (rank === 0 && zeroCount++ > MAX_SUGGESTIONS) break;`),
which is safe because nothing can outrank them.

### 1.3 `ClientRound` under-declares what actually crosses the wire

[src/lib/client-types.ts:42](src/lib/client-types.ts#L42) vs
[src/lib/round.ts:54](src/lib/round.ts#L54)

`client-types.ts` exists so that "it is obvious at a glance what the client is allowed to
know." But `toView()` returns `guesses: round.guesses` — i.e. `RoundGuess[]`, which carries
`guessedKey` — while `ClientRound.guesses` declares only `{ outcome, label? }`.

The extra field is harmless in itself (it's the player's own guess, echoed back). The problem
is that the file's stated guarantee is false: the wire shape is *wider* than the type says,
and TypeScript can't catch a future widening either, because `toView`'s return type
(`RoundView`) is declared independently. See §4.1 for the structural fix.

### 1.4 `applyMove` is an unguarded read-modify-write

[src/lib/round.ts:177-209](src/lib/round.ts#L177-L209)

`loadRound` → mutate → `save` has no CAS or lock. Two concurrent moves on the same round both
read stage *N* and both write `guesses.length === N+1`; the later write wins and one move is
silently lost.

Not exploitable for advantage (you can lose a guess, never gain one) and the client guards
`status !== 'in-progress'`, but a fast double-click on SKIP can produce a request that appears
to do nothing. If you want it airtight, Upstash supports the `WATCH`/`MULTI` pattern, or you
can store a monotonic `version` on `RoundState` and write with `nx`-style compare-and-set.

Low priority — worth a comment acknowledging it at minimum, since every other concurrency
concern in this codebase (`setIfAbsent` for daily snapshots, singleton limiters) is explicitly
reasoned about.

### 1.5 No request timeouts on any upstream fetch

All 12 `fetch` call sites (`deezer.ts`, `spotify.ts`, `spotify-embed.ts`, `itunes.ts`,
`api/audio/[roundId]/route.ts`) omit `signal`. A hung upstream holds a serverless invocation
until the platform kills it, and `pickAnswer` can chain up to 8 of them sequentially.

This matters more here than in most apps because the rate limiters hold a **concurrency slot**
for the duration of `fn` ([limiter.ts:71-82](src/lib/limiter.ts#L71-L82)) — one stalled Deezer
request occupies 1 of 8 slots process-wide for the whole warm instance.

Cheap fix, one line per call site:

```ts
fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(8_000) })
```

`deezerGet` already wraps `fetch` in try/catch and maps the throw to
`{ type: 'NetworkError', code: -1 }`, which `isTransient` correctly treats as
non-cacheable — so Deezer needs only the flag. The audio proxy needs a longer budget (it's a
streaming read).

### 1.6 `PlayButton` gates on "any buffer" rather than "this round's buffer"

[src/components/PlayButton.tsx:41](src/components/PlayButton.tsx#L41)

```ts
if (!player.ready) { setState('loading'); await player.load(roundId); }
```

`ready` is `buffer !== null` ([audio.ts:37-39](src/lib/audio.ts#L37-L39)) — it says nothing
about *which* round the buffer belongs to. Correctness currently rests entirely on
`startRound` calling `fragmentPlayer().reset()`
([store/game.ts:123](src/store/game.ts#L123)). `resumeRound` does not reset, so the invariant
holds only because a resume implies a fresh page load.

`load()` is already idempotent on `loadedRoundId` ([audio.ts:55](src/lib/audio.ts#L55)), so
the guard is both redundant and the weaker of the two checks. Simplify and harden at once:

```ts
if (!player.ready) setState('loading');
await player.load(roundId);   // no-ops when this round is already decoded
```

`FragmentPlayer.ready` then has no callers and can go.

### 1.7 Reveal-bar segments overflow, and the wrap comment is wrong

[src/components/RevealBar.tsx:63-64](src/components/RevealBar.tsx#L63-L64)

```tsx
{/* Segments wrap to two rows on narrow screens (§9). */}
<div className="flex w-full gap-0.5">
```

There is no `flex-wrap`, so they never wrap. And since the six widths are renormalised to
exactly 100% ([:35-39](src/components/RevealBar.tsx#L35-L39)) while each child is `shrink-0`,
the five 2 px gaps push total width to `100% + 10px` — a small guaranteed overflow at every
viewport.

Fix: `box-sizing` won't help with percentage widths plus gaps. Either drop the gap and use a
1 px inset border, or reserve it — `width: calc(${width}% - 2px)` — or let the segments shrink
proportionally (`flex: 0 1 auto` with `flex-basis` set to the percentage), which preserves the
proportionality the comment is protecting. Then either implement wrapping or delete the claim.

### 1.8 Effects-off setting flashes on every page load

[src/components/EffectsToggle.tsx:27-29](src/components/EffectsToggle.tsx#L27-L29)

The `reduce-effects` class is applied to `<html>` in an effect, i.e. after hydration. A player
who has turned effects off still gets scanlines, vignette, drift, and chromatic fringing
painted on first frame, then removed — the exact flicker the toggle exists to avoid.

Standard fix: a small blocking inline script in
[layout.tsx](src/app/layout.tsx#L34) that reads `localStorage` and stamps the class before
paint, with `suppressHydrationWarning` on `<html>`. The effect then only handles later
toggles.

Related, [globals.css:172-173](src/app/globals.css#L172-L173):

```css
.reduce-effects body,
body.reduce-effects { background-image: none; }
```

The second selector is dead — the class is only ever set on `documentElement`.

### 1.9 An iTunes outage poisons the 30-day negative cache

[src/lib/itunes.ts:22-38](src/lib/itunes.ts#L22-L38) →
[src/lib/resolve.ts:99-113](src/lib/resolve.ts#L99-L113)

`resolveUncached` tracks `sawTransientFailure` so that a network blip is never mistaken for a
catalogue fact — NOTES.md is explicit about why this matters:

> A transient network or quota failure must not mark a playable track unplayable for 30 days —
> in daily mode that desyncs players, since the seeded walk would skip it for some and not
> others.

But the flag is only ever set from the two **Deezer** tiers
([:78](src/lib/resolve.ts#L78), [:95](src/lib/resolve.ts#L95)). Tier 3 cannot set it, because
`searchItunes` swallows every failure mode into the same empty array:

```ts
const res = await fetch(url, { cache: 'no-store' });
if (!res.ok) return [];      // 403, 503, rate-limit HTML page…
// …
} catch { return []; }        // network error, JSON parse failure
```

So "iTunes is down" and "iTunes has never heard of this song" are indistinguishable to the
caller, and the tier-4 verdict is written with `cacheable: !sawTransientFailure` — i.e.
**cached**. An iTunes outage during a pool's first plays permanently marks those tracks
unplayable for 30 days. This is precisely the failure the `cacheable` mechanism was built to
prevent; tier 3 just isn't wired into it.

Narrow today: tiers 0/1 short-circuit for every Deezer-native and Spotify-embed track, so tier
3 is only reached by an embed track whose `audioPreview.url` is missing. It stops being narrow
the moment the Spotify Web API gate lifts — those pools carry ISRCs but no previews, so tier 3
becomes a routine path.

Fix — return the failure rather than erasing it:

```ts
type ItunesOutcome = { ok: true; results: ItunesResult[] } | { ok: false; transient: true };
```

and `if (!r.ok) sawTransientFailure = true;` alongside the Deezer tiers. Note that iTunes is
also the tier most likely to fail: it is IP-limited to ~20/min and sits behind a bucket
configured at 15/min.

---

## 2. Input validation on the public API

Every route parses its body with a cast (`as { … }`) and no runtime validation. Given how
carefully the *internal* boundaries are policed, the external one is conspicuously open.

### 2.1 `descriptor` is trusted verbatim

[src/app/api/pool/route.ts:23-26](src/app/api/pool/route.ts#L23-L26),
[src/app/api/round/route.ts:15-31](src/app/api/round/route.ts#L15-L31)

`buildPool(descriptor)` dispatches on `descriptor.kind` with a nested ternary whose **final
branch is unguarded** ([pool.ts:132-136](src/lib/pool.ts#L132-L136)) — anything that isn't a
recognised playlist kind falls into `buildArtistPool`, which then reads
`descriptor.artistIds` and throws a `TypeError` that surfaces as a generic 502.

More importantly, `{ kind: 'artists', artistIds: [ …200 ids… ], depth: 'deep' }` makes the
server do a whole-discography build **inside a single handler** — precisely the thing
`/api/pool/artists` was built to avoid ([artists.ts:64-70](src/lib/artists.ts#L64-L70)). It is
uncapped and unauthenticated.

Minimum fix — validate the union and bound it:

```ts
function parseDescriptor(d: unknown): PoolDescriptor {
  if (!d || typeof d !== 'object') throw new AppError('bad-input', 'descriptor not an object');
  const k = (d as PoolDescriptor).kind;
  if (k === 'spotify-playlist' || k === 'deezer-playlist') { /* validate playlistId shape */ }
  if (k === 'artists') { /* validate source/depth enums, cap artistIds at MAX_ARTISTS */ }
  throw new AppError('bad-input', `unknown descriptor kind`);
}
```

`MAX_ARTISTS` currently lives only in the client
([artists/page.tsx:18](src/app/artists/page.tsx#L18)); move it to `config.ts` and enforce it
server-side in both routes. A tiny hand-written validator is enough — no need for a schema
library.

### 2.2 `/api/pool/artists` accepts an unbounded artist list and an unchecked index

[src/app/api/pool/artists/route.ts:40-66](src/app/api/pool/artists/route.ts#L40-L66)

`artists` is only checked for non-emptiness; `index` is not range-checked (this is the trigger
for §1.1); `depth` and `source` are cast, not validated.

### 2.3 `getPool` doesn't verify the fallback descriptor matches the poolId

[src/lib/pool.ts:153-161](src/lib/pool.ts#L153-L161)

On a cache miss, `buildPool(fallback)` returns a pool whose id is `poolIdFor(fallback)`, which
need not equal the requested `poolId`. The result stays self-consistent (the round stores
`pool.id`), so this isn't a leak — but it means a stale client can silently end up on a
different pool than it asked for. A cheap assertion would make the intent explicit:

```ts
if (poolIdFor(fallback) !== poolId) throw new AppError('bad-input', 'descriptor does not match poolId');
```

### 2.4 "Trimmed" copy is misleading for filtered-out tracks

[src/lib/pool.ts:80](src/lib/pool.ts#L80), [api/pool/route.ts:57](src/app/api/pool/route.ts#L57)

`buildDeezerPlaylist` filters unplayable tracks (`.filter((t) => t.preview)`) and then sets
`trimmed: total > tracks.length`. For NOTES.md's own example — "Rock Essentials", 88 playable
of 100 — the player is told *"Trimmed to the first 88 of 100 tracks."* Nothing was trimmed;
12 tracks had no preview. Worth distinguishing `cappedAt` from `filteredOut` so the message
can say which happened.

---

## 3. Dead code

All confirmed unused by grep across `src/` and `scripts/`. Several carry docstrings asserting
a use that doesn't exist, which is the real cost — the comments actively mislead.

| Symbol | Location | Note |
| --- | --- | --- |
| `peekAudio` | [resolve.ts:46](src/lib/resolve.ts#L46) | Docstring says "used by round selection to prefer already-known-good tracks", and [NOTES.md](NOTES.md) repeats it. `round.ts` never calls it. Either wire it in or delete both. |
| `usingMemoryKv` | [kv.ts:119](src/lib/kv.ts#L119) | "so the UI/README can say so honestly" — never wired to either. A dev-only banner would be genuinely useful given how loudly NOTES warns about deploying without Upstash. |
| `isQuotaError` | [deezer.ts:26](src/lib/deezer.ts#L26) | Quota (`code: 4`) is handled incidentally by `isTransient`'s `code !== 800`. |
| `audioLoading` | [store/game.ts:37,74](src/store/game.ts#L37) | Declared and initialised, never set or read. |
| `audioError` | [store/game.ts:38,75,122](src/store/game.ts#L38) | Cleared in `startRound`, never read — the play page uses its own `useState` ([play/page.tsx:36](src/app/play/page.tsx#L36)). |
| `RoundState.offsetMs` | [types.ts:117](src/lib/types.ts#L117), [round.ts:152](src/lib/round.ts#L152) | Always `0`. |
| `PlayButton.offsetMs` prop | [PlayButton.tsx:16,21](src/components/PlayButton.tsx#L16) | Never passed; defaults to 0. Vestigial from cut Premium mode — `FragmentPlayer.play`'s offset parameter is still genuinely used by `RoundResult`, so keep that. |
| `GuessRow.disabled` prop | [GuessRow.tsx:66,69](src/components/GuessRow.tsx#L66) | Never passed. Arguably *should* be, between submitting a guess and the response. |
| re-export `{ capRoundRobin, dedupeTracks }` | [pool.ts:20](src/lib/pool.ts#L20) | Every consumer imports from `./dedupe` directly. |
| re-export `{ normalizeIsrc }` | [resolve.ts:19](src/lib/resolve.ts#L19) | Same — `match.test.ts` imports from `./isrc`. |
| `'playlist-too-short'` | [errors.ts:12,45](src/lib/errors.ts#L12) | Never thrown; `SMALL_POOL_WARNING` is surfaced as a warning, not an error. Copy is written and unused. |
| `SPOTIFY_REDIRECT_URI` | [config.ts:54](src/lib/config.ts#L54) | Never read. Deliberate per NOTES ("becomes relevant the moment anyone revisits this") — fine to keep, but it belongs next to the other Premium-mode remnants with a comment saying so. |
| `fetchPlaylistMeta`, `fetchPlaylistTracks`, `fetchArtist` | [spotify.ts:174,214,287](src/lib/spotify.ts#L174) | Unreachable while the embed path is primary. Explicitly deliberate per NOTES §"Spotify's Web API is closed" — keep, but note that `tsc` and ESLint will never tell you if they rot. The `ISRC_COVERAGE_FLOOR` fallback in particular has never executed. |

The last two rows are *intentional* dead code with a documented reason. The rest is drift.

---

## 4. Simplifications, refactors, and hot paths

### 4.1 `RoundView` and `ClientRound` are the same type, declared twice

[round.ts:20-34](src/lib/round.ts#L20-L34) vs [client-types.ts:35-47](src/lib/client-types.ts#L35-L47)

Two hand-synced definitions with nothing linking them — and they have already drifted (§1.3).
`client-types.ts` imports only from `types.ts`, which has no `server-only`, so there's no
barrier to the obvious fix:

```ts
// round.ts
import type { ClientRound } from './client-types';
export function toView(round: RoundState): ClientRound { … }
```

Delete `RoundView` entirely. The wire contract then has exactly one definition, in the file
whose whole purpose is to hold it, and adding a field to `RoundGuess` becomes a compile error
at the projection instead of a silent widening.

This is the single highest-leverage cleanup in the codebase: it converts the project's
central safety property from a convention into a type check.

### 4.2 `ClientPool` is assembled twice, with divergent copy

[api/pool/route.ts:28-58](src/app/api/pool/route.ts#L28-L58) and
[api/pool/artists/route.ts:90-104](src/app/api/pool/artists/route.ts#L90-L104)

Both map tracks to `{ key, title, artist }` and both compute a warning — but the artist route
inlines a *third* wording of the trimmed message and cannot produce the Spotify-specific
variant. Extract one helper next to the `Pool` type it projects:

```ts
// lib/pool.ts
export function toClientPool(pool: Pool): ClientPool { … }
```

This is the pool-side counterpart to `toView()`, and it deserves the same "this is the only
place a Pool becomes a response body" comment.

### 4.3 `guess` and `skip` are the same function

[store/game.ts:180-202](src/store/game.ts#L180-L202) — identical but for the URL and body.

```ts
async function move(path: string, body?: unknown) {
  const { round } = get();
  if (!round || round.status !== 'in-progress') return;
  try {
    const next = await post<ClientRound>(`/api/round/${round.roundId}/${path}`, body);
    set({ round: next });
    finishIfOver(next, set, get);
  } catch (e) { set({ error: e as ApiError }); }
}
```

While there: [game.ts:226](src/store/game.ts#L226) rebuilds a namespaced key by hand —
`` `${round.track.source}:${round.track.id}` `` — instead of calling `trackKey()`
([types.ts:42](src/lib/types.ts#L42)), which is a pure, client-safe function. That's a second
place the key format is defined; if it ever changes, `recentKeys` silently stops excluding
anything.

### 4.4 `RoundResult` duplicates its playback logic

[RoundResult.tsx:51-54](src/components/RoundResult.tsx#L51-L54) and
[:101-104](src/components/RoundResult.tsx#L101-L104) are the same four lines. Extract:

```ts
const playFull = useCallback(() => {
  setPlayingFull(true);
  fragmentPlayer().play(0, round.fullMs ?? FULL_PREVIEW_MS)
    .catch(() => undefined)
    .finally(() => setPlayingFull(false));
}, [round.fullMs]);
```

The `?? 30_000` fallback also appears twice here and the literal `30_000` is hard-coded a
third time in [round.ts:56](src/lib/round.ts#L56). One `FULL_PREVIEW_MS` in `config.ts`,
please — it sits right beside `LADDER_MS`, whose comment already makes the case for deriving
rather than repeating.

### 4.5 `rankTracks` compiles a RegExp per track per keystroke

[GuessRow.tsx:44](src/components/GuessRow.tsx#L44) — `new RegExp(\`\\b${escapeRe(q)}\`)`
inside the loop. Hoist it above the `for`; the query is constant across the scan. (Note `\b`
before a query starting with punctuation never matches, so that branch quietly degrades to the
`includes` case — harmless, but worth a comment.)

### 4.6 `buildPool`'s nested ternary hides the missing default

[pool.ts:129-141](src/lib/pool.ts#L129-L141). A `switch` on `descriptor.kind` with an
exhaustiveness check gives you §2.1's guard for free:

```ts
switch (descriptor.kind) {
  case 'spotify-playlist': return …;
  case 'deezer-playlist':  return …;
  case 'artists':          return …;
  default: { const _never: never = descriptor; throw new AppError('bad-input', 'unknown descriptor kind'); }
}
```

The same shape appears at [page.tsx:137-143](src/app/page.tsx#L137-L143) and
[share.ts:27](src/lib/share.ts#L27) — less important there, but the mode→label map in
`share.ts` and the mode→blurb table on the landing page are two descriptions of the same three
modes.

### 4.7 `config.ts` mixes client-bundled constants with server env

[config.ts](src/lib/config.ts) is imported by client components (`RevealBar`, `GuessSlots`,
`stats.ts`, `share.ts`, the stats page) *and* holds `process.env` reads at module scope
([:46-55](src/lib/config.ts#L46-L55)). Those values are inlined into the client bundle at
build time. Nothing secret leaks — market codes and a redirect URI — but the project already
treats "what does the client know" as a first-class, auditable question
(`client-types.ts`, `server-only`), and this file quietly opts out of it.

Split into `config.ts` (ladder, caps, TTLs — shared) and a `config.server.ts` carrying
`import 'server-only'` plus the env-derived values. Then the boundary is enforced by the build
rather than by reading carefully.

### 4.8 `smoke.ts` re-implements `normalizeIsrc`

[scripts/smoke.ts:327](scripts/smoke.ts#L327) redefines a function that
[isrc.ts](src/lib/isrc.ts#L9) was split out of `resolve.ts` *specifically so scripts could
import it*:

> Kept free of `server-only` so tests and scripts can import it directly.

`smoke.ts` already imports `../src/lib/limiter` and `../src/lib/match`, so the precedent is
set. Importing it also makes assertion 6 test the *real* normaliser rather than a copy that
can drift.

(The duplicated `deezer<T>` fetcher and the local `PoolTrack`/`DeezerTrack` types are a
different case — a smoke test that verifies third-party assumptions arguably *should* re-derive
its own client. That's defensible; the `normalizeIsrc` copy isn't, because it's testing app
logic, not an upstream fact.)

### 4.9 The rate limiter fans out one polling timer per queued task — measured

[src/lib/limiter.ts:54-68](src/lib/limiter.ts#L54-L68)

`drain()` schedules a `setTimeout` whenever it returns with a non-empty queue, and `drain()` is
called from three places: every `run()` ([:73](src/lib/limiter.ts#L73)), every completion's
`finally` ([:80](src/lib/limiter.ts#L80)), and every previously-scheduled timer. Nothing
tracks whether a drain is already pending, so each queued caller ends up with its own
re-scheduling 15 ms poll loop.

Measured on a faithful copy of the class, 40 concurrent tasks through the `deezerLimiter`'s
shape (`capacity: 40, concurrency: 8`), each task taking 120 ms:

```
setTimeout calls scheduled:               1375
peak concurrently-pending drain timers:     63
```

Worth noting the wait calculation reinforces this: when the queue is blocked on
**concurrency** rather than tokens or a pause, both entries in `waits` are `0`, so `wait`
falls to the `Math.max(15, …)` floor and the bucket busy-polls at 15 ms until a slot frees.

One-line fix — a single shared handle:

```ts
private timer: ReturnType<typeof setTimeout> | null = null;
// …in drain(), replacing the bare setTimeout:
if (this.queue.length && !this.timer) {
  this.timer = setTimeout(() => { this.timer = null; this.drain(); }, wait);
}
```

Not a correctness bug — throughput and ordering are unaffected — but it is pure waste in a
module whose header comment is specifically about being careful with shared state, and it
scales with queue depth.

### 4.10 `isQualifier` recompiles 24 regexes on every call — measured

[src/lib/match.ts:84-87](src/lib/match.ts#L84-L87)

```ts
return SUFFIX_KEYWORDS.some((k) => new RegExp(`\\b${k}\\b`).test(s));
```

`SUFFIX_KEYWORDS` is a module constant of 24 entries, so the pattern set never varies — yet a
fresh `RegExp` is constructed per keyword, per call. `normalizeTitle` calls `isQualifier` once
per bracketed group plus once per trailing dash segment, and `dedupeTracks` calls
`normalizeTitle` on every track.

Measured over one 500-track discography pass with typical titles
(`"… (Remastered 2011) - Live at Wembley"`):

```
RegExp compilations for one 500-track dedupe pass: 2500
```

Hoist the compiled set to module scope:

```ts
const QUALIFIER_RE = SUFFIX_KEYWORDS.map((k) => new RegExp(`\\b${k}\\b`));
const isQualifier = (segment: string) => {
  const s = segment.toLowerCase();
  return QUALIFIER_RE.some((re) => re.test(s));
};
```

Same fix class as §4.5, and both are in paths that run per-track or per-keystroke. Neither is
currently a user-visible problem — NOTES.md measures a Queen Deep pool at ~9.5 s dominated by
network — but both are free.

---

## 5. Tests — the biggest gap

39 passing tests, all of them on `match.ts`, `dedupe.ts`, and `isrc.ts`. Those are good tests;
several encode real bugs found against live data.

But the two invariants NOTES.md calls load-bearing are untested:

### 5.1 Daily determinism has no test at all

NOTES.md, "Landmines":

> Don't turn the seeded walk into a random-retry loop. Daily mode's whole promise rests on it
> being an *ordered* walk over an immutable snapshot.

`seed.ts` is pure, dependency-light, and has no `server-only`. It is *trivially* testable and
has no tests:

- `seededPermutation(n, seed)` is a permutation (no dups, no drops) and is stable for a fixed
  seed across runs.
- `poolIdFor` is order-insensitive over `artistIds` — the property [:52-54](src/lib/seed.ts#L52-L54)
  explicitly claims makes shared daily links work.
- `poolIdFor` distinguishes `spotify-playlist|X` from `deezer-playlist|X`.
- `utcDateStamp` doesn't drift across timezones.

Given that a regression here fails *silently* — two players just get different songs, visible
only when they compare share grids — this is the highest-value test file to add.

### 5.2 `toView`'s no-leak guarantee is untestable as structured

[round.ts:1](src/lib/round.ts#L1) imports `server-only`, which throws under plain Node:

```
$ node -e "require('server-only')"
This module cannot be imported from a Client Component module.
```

So the single most safety-critical function in the project — the one NOTES.md calls out under
"The one function that must not leak" — cannot be reached by a unit test. That's why it has
none.

Two fixes, either works:

- **Preferred, and idiomatic here:** extract `toView` into a pure `lib/round-view.ts` with no
  `server-only`, exactly as `isrc.ts` and `dedupe.ts` were extracted for this same reason. Then
  assert directly that an in-progress `RoundState` projects to an object with no `answer`, no
  `answerKey`, no `audio`, and no `previewUrl` — and that a finished one reveals the track but
  still strips `previewUrl`. Combined with §4.1, that property becomes both type-checked and
  test-enforced.
- Or add a `vitest.config.ts` with `resolve.conditions: ['react-server']`, or alias
  `server-only` to a stub. Less invasive, but it makes *all* server modules importable in
  tests, which weakens the boundary the directive exists to enforce.

### 5.3 Smaller test gaps

- No `vitest.config.ts` exists at all; the suite runs on defaults. Adding one is a prerequisite
  for 5.2's second option anyway.
- `match.test.ts` contains the `dedupeTracks`, `capRoundRobin`, and `normalizeIsrc` suites.
  Split into `dedupe.test.ts` and `isrc.test.ts` so the filename predicts the contents.
- `buildShareText` ([share.ts:20](src/lib/share.ts#L20)) is pure and untested — grid length,
  the `X/6` loss case, and unused-slot padding are all one-liners.
- `recordResult` ([stats.ts:88](src/lib/stats.ts#L88)) is untested despite NOTES.md recording a
  real bug fixed there (reference-identity for `useSyncExternalStore`). A test asserting
  `recordResult(...) !== previousSnapshot` would pin exactly that regression.

---

## 6. Minor / polish

- **No `error.tsx`, `global-error.tsx`, or `not-found.tsx` anywhere in `src/app`.** The app has
  bespoke, typed copy for every *expected* failure ([errors.ts](src/lib/errors.ts),
  `ErrorPanel`) and nothing at all for the unexpected one — an unhandled render error drops the
  player onto Next's default error page, with no cabinet chrome and no recovery path. A
  ~15-line `app/error.tsx` reusing `Shell` + `ErrorPanel` with a `reset()` button closes the
  gap; `not-found.tsx` is a nice-to-have given `/play` already `router.replace('/')`s on a
  missing pool. (Conventions: `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/error.md`.)
- **No Open Graph / Twitter metadata.** [layout.tsx:27-30](src/app/layout.tsx#L27-L30) sets
  `title` and `description` only. For a game whose end state is a COPY SCORE button, a pasted
  link rendering bare in Slack/Discord/iMessage is a real product gap — and it's a few lines in
  the existing `metadata` export.
- **Stats and prefs don't sync across tabs.** [stats.ts](src/lib/stats.ts),
  [prefs.ts](src/lib/prefs.ts) both maintain a listener set but never subscribe to
  `window.addEventListener('storage', …)`. Two open tabs diverge until reload. ~3 lines each,
  and the external-store plumbing is already in place.
- **`getToken()` has no in-flight dedupe.** [spotify.ts:22-44](src/lib/spotify.ts#L22-L44) —
  N concurrent cold requests each POST for a token. Cache the *promise*, not just the value.
- **The 429 retry loop reuses a possibly-expired token.**
  [spotify.ts:46-72](src/lib/spotify.ts#L46-L72) captures `token` once outside the loop but can
  sleep up to 30 s per attempt across 3 attempts. Move `getToken()` inside the loop.
- **Stray trailing comma.** [spotify.ts:66](src/lib/spotify.ts#L66) — `…, 502, );`
- **Landing-page example counts are hard-coded.**
  [page.tsx:28-33](src/app/page.tsx#L28-L33) — `count: 100` etc. will drift as the playlists
  change, and the comment notes these were verified live. Either drop the count or fetch it.
- **`artists/page.tsx` build loop can exit silently.**
  [artists/page.tsx:71-91](src/app/artists/page.tsx#L71-L91) — if the final response somehow
  lacks `done`, the loop completes with no pool and no error, leaving the user on a button that
  appears to do nothing. Add a trailing `throw`.
- **Failed artist builds leave state in KV for 7 days.**
  [api/pool/artists/route.ts:70](src/app/api/pool/artists/route.ts#L70) uses `TTL.pool`. A
  partial build is not a pool; a much shorter TTL (say 30 min) is more honest and bounds the
  §1.1 blast radius.
- **`next.config.ts` is an empty stub.** Four `eslint-disable @next/next/no-img-element`
  comments exist because no image loader is configured
  ([page.tsx:117](src/app/page.tsx#L117), [RoundResult.tsx:72](src/components/RoundResult.tsx#L72),
  [artists/page.tsx:157](src/app/artists/page.tsx#L157)). Configuring `images.remotePatterns`
  for the Deezer/Spotify/Apple CDNs would remove all four and get you sizing and lazy-loading.
  Reasonable to skip deliberately — but if so, say so in the config.

---

## 7. Documentation drift

The prose in this repo is unusually load-bearing — NOTES.md and README.md are how the next
person avoids re-learning three external findings the hard way. Three claims no longer match
the code, which is worse than no claim at all.

### 7.1 README says `npm run dev` binds `127.0.0.1`. It binds `0.0.0.0`.

[README.md:109-110](README.md#L109-L110):

> `npm run dev` binds `127.0.0.1` for this reason.

`package.json` has `"dev": "next dev"` — no `-H` flag. Per the local Next 16.3.1 docs
(`node_modules/next/dist/docs/01-app/03-api-reference/06-cli/next.md:71`), `--hostname`
**defaults to `0.0.0.0`**. So the dev server is bound to every interface and is reachable from
anything on the same network — mildly relevant on a café Wi-Fi, and squarely contrary to what
the README tells you.

Either make the doc true — `"dev": "next dev -H 127.0.0.1"`, which also nudges you toward the
right URL for the Spotify callback trap the surrounding section is about — or delete the
sentence. The first is better: the README's advice to browse to `127.0.0.1` is currently
enforced by nothing.

### 7.2 README's tier table puts Deezer-native previews at tier 0; the code says tier 1

[README.md:152](README.md#L152) lists tier 0 as *"Spotify embed `p.scdn.co`, or a Deezer-native
`preview`"*. [resolve.ts:62-68](src/lib/resolve.ts#L62-L68) assigns Deezer-native tracks
`{ tier: 1, provider: 'deezer', deezerId }`, and [types.ts:58](src/lib/types.ts#L58) confirms
tier 1 covers both ISRC-resolved and pool-native Deezer.

This matters because `smoke.ts` prints a tier breakdown, and NOTES.md calls tier-1 coverage
"the number that tells you whether this design works." Reading that number against the README's
table would mislead. The code is right; fix the doc.

### 7.3 NOTES.md and `peekAudio` claim a caller that doesn't exist

Covered in §3 — repeating it here because the fix has two halves: deleting the function is not
enough if [NOTES.md](NOTES.md)'s architecture map still implies round selection consults the
cache first.

**Not repeated here:** NOTES.md's own "If you pick this up next" list (the `?pool=` deep link,
moving `recentKeys` to `sessionStorage`, `capRoundRobin` never having run against a real
over-cap pool). Those are known, deliberate, and correctly triaged — this review doesn't
re-litigate them.

---

## Suggested order

1. **§1.1** sparse-array crash + **§2.1/§2.2** descriptor and index validation — same area,
   one pass, closes a 500 and an uncapped-work vector.
2. **§1.2** delete the autocomplete early exit — one line, fixes an unguessable-song bug.
3. **§4.1** collapse `RoundView` into `ClientRound` — makes the anti-spoiler guarantee a type
   check and fixes §1.3.
4. **§5.1 + §5.2** extract `toView` to a pure module and add `seed.test.ts` — puts both
   load-bearing invariants under test.
5. **§1.9** wire tier 3 into `sawTransientFailure` — small, and closes the last hole in a
   mechanism that already exists and is already reasoned about.
6. **§1.5** `AbortSignal.timeout` on all 12 fetch sites.
7. **§3** delete the dead code, and **§7** fix the three doc claims — same pass, since most of
   the dead code has a docstring or NOTES.md line asserting a use it doesn't have.
8. §4.2–§4.10 and §6 as convenient. §4.9 and §4.10 are one-line changes with measured payoff.

Items 1–5 are roughly a half-day and address everything that can produce a wrong result. The
rest is genuine but discretionary.

---

## Not findings

Flagging these so they don't get "fixed" by a later reader — all verified as deliberate and
correct:

- **Deezer preview URLs are minted, not cached; Spotify embed and iTunes URLs are stored
  directly.** The asymmetry is load-bearing (Deezer signs with a 15-min expiry; the others
  don't). [NOTES.md](NOTES.md) is emphatic and right.
- **Conditional tier-4 negative caching** (`cacheable` in
  [resolve.ts:113](src/lib/resolve.ts#L113)) — a transient failure must not mark a track dead
  for 30 days, because that desyncs daily mode.
- **`remix`/`acoustic`/`demo` absent from `SUFFIX_KEYWORDS`** — they denote different
  recordings; stripping them would let the matcher accept a remix.
- **The blocklist running on raw strings before normalisation** — normalisation strips
  `(Karaoke Version)` as a qualifier.
- **Module-level singleton rate limiters** — per-request buckets would let concurrent players
  each spend the full budget.
- **`PlayButton` reset via `key={round.roundId}`** and `RoundResult`'s `playingFull`
  initialising to `true` — both avoid `react-hooks/set-state-in-effect`.
- **`normalizeIsrc` living alone in `isrc.ts`** — so tests can import it without `server-only`.
  (§4.8 asks `smoke.ts` to actually *use* it, which reinforces rather than undoes this.)
- **The attempt budget counting candidates walked, not network calls** — what makes warm and
  cold caches traverse the same prefix.
- **`BROWSER_UA` in `spotify-embed.ts`** — a default fetch UA gets a different payload.
- **`/api/audio/{roundId}` serving the full 30 s preview rather than the unlocked slice.** A
  determined player can pull the whole clip from the Network tab. NOTES.md documents this as a
  known accepted limitation with correct reasoning (per-stage slicing means re-fetch and
  re-decode, and MP3 isn't cleanly seekable at arbitrary byte offsets). Flagging it only so
  it's clear it was considered, not missed.
- **Stats being client-side and trivially forgeable.** Inherent to localStorage; §2 of the
  brief specifies no database for v1.
