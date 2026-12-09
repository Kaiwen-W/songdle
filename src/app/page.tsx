'use client';

import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Shell, ErrorPanel } from '@/components/Shell';
import { useGame } from '@/store/game';
import { LADDER_MS, MAX_GUESSES, SMALL_POOL_WARNING } from '@/lib/config';
import { formatDurationShort } from '@/lib/format';
import { dailyKey, loadDaily, loadDailyServer, subscribeDaily } from '@/lib/daily';
import { TAGLINE } from '@/lib/copy';

/**
 * Landing screen (§8): one prominent input for a playlist link, the game
 * explained in a line, and the rules a click away.
 *
 * Spotify and Deezer links both work and neither needs credentials. Spotify
 * playlists come in through the public embed page rather than the Web API,
 * which is closed to this app key — see `lib/spotify-embed.ts`.
 */

/**
 * Seeded examples so a first-time player can start without leaving to find a
 * playlist. Verified live with track counts checked — examples that 404 would
 * be the first thing a new player sees break.
 *
 * The Spotify entries are editorial playlists, which the Web API refuses to
 * read at all. The embed path has no such restriction, so unlike §8's warning
 * these are safe to ship as examples.
 */
const EXAMPLES = [
  { url: 'https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe', label: 'All Out 80s', source: 'SPOTIFY' },
  { url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M', label: 'Today’s Top Hits', source: 'SPOTIFY' },
  { url: 'https://www.deezer.com/playlist/1306931615', label: 'Rock Essentials', source: 'DEEZER' },
  { url: 'https://www.deezer.com/playlist/8716319082', label: 'Indie Rock Essentials', source: 'DEEZER' },
];

/**
 * The rules, stated once.
 *
 * Everything here was previously knowable only by playing: the slot count, the
 * ladder, and — the one that actually confuses people — that guesses are drawn
 * from the playlist rather than typed freely. The ladder is mapped from
 * LADDER_MS so it cannot drift from the game.
 */
function HowToPlay() {
  return (
    <details className="mt-6 bg-bezel bevel">
      <summary className="hud cursor-pointer px-3 py-3 text-[11px] text-phosphor-dim hover:text-phosphor">
        HOW TO PLAY
      </summary>
      <div className="flex flex-col gap-3 px-3 pb-3 text-xs text-phosphor-dim">
        <p>
          You get {MAX_GUESSES} guesses. The first is {formatDurationShort(LADDER_MS[0])} of audio —
          that is all.
        </p>
        <p>Every wrong guess or skip unlocks a little more:</p>
        <p className="hud flex flex-wrap gap-x-2 gap-y-1 text-[11px] text-phosphor">
          {LADDER_MS.map((ms, i) => (
            <span key={ms}>
              {formatDurationShort(ms)}
              {i < LADDER_MS.length - 1 && <span className="text-phosphor-dim"> →</span>}
            </span>
          ))}
        </p>
        <p>
          Guesses come from the playlist you picked, so start typing and choose from the list. Get
          it before the audio runs out.
        </p>
      </div>
    </details>
  );
}

export default function Landing() {
  const router = useRouter();
  const { pool, phase, error, loadPool, clearError, reset, startSet } = useGame();
  const [input, setInput] = useState('');
  /** Which example is mid-load, so the pressed one can say so (§8). */
  const [pendingExample, setPendingExample] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  /**
   * The landing screen exists to receive a pasted link, so put the caret there.
   * Desktop only — on a phone this would raise the keyboard over the examples
   * before the player has read what the game is.
   */
  useEffect(() => {
    if (!window.matchMedia('(min-width: 640px)').matches) return;
    inputRef.current?.focus();
  }, []);

  const daily = useSyncExternalStore(subscribeDaily, loadDaily, loadDailyServer);
  const dailyDone = pool ? daily[dailyKey(pool.poolId)] !== undefined : false;

  async function submit(value: string) {
    if (!value.trim()) return;
    await loadPool(value.trim());
  }

  async function submitExample(url: string) {
    setPendingExample(url);
    try {
      await submit(url);
    } finally {
      setPendingExample(null);
    }
  }

  function start(mode: 'endless' | 'set' | 'daily') {
    // Clears the previous set's progress. Without it `setIndex` stays at
    // SET_LENGTH and the play screen renders the old results forever.
    if (mode === 'set') startSet();
    router.push(`/play?mode=${mode}`);
  }

  return (
    <Shell footer>
      {!pool && (
        <>
          {/* The game, in a line. This lived only in a <meta> tag before. */}
          <p className="mb-6 text-sm text-phosphor-dim">{TAGLINE}</p>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit(input);
            }}
            className="flex flex-col gap-3"
          >
            <label htmlFor="playlist" className="hud text-xs text-phosphor">
              INSERT PLAYLIST
            </label>
            <input
              ref={inputRef}
              id="playlist"
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="PASTE A SPOTIFY OR DEEZER PLAYLIST LINK"
              autoComplete="off"
              className="h-14 w-full bg-bezel bevel-inset px-3 text-sm text-phosphor
                         placeholder:text-xs placeholder:text-phosphor-dim"
            />
            <button
              type="submit"
              disabled={phase === 'loading' || !input.trim()}
              className="hud bg-phosphor px-4 py-4 text-sm text-void hover:bg-phosphor-dim
                         disabled:bg-phosphor-ghost disabled:text-void/60"
            >
              {phase === 'loading' && !pendingExample ? 'READING…' : 'START'}
            </button>
          </form>

          <div className="mt-6">
            <p className="hud mb-2 text-[11px] text-phosphor-dim">OR TRY ONE OF THESE</p>
            <div className="flex flex-col gap-2">
              {EXAMPLES.map((ex) => (
                <button
                  key={ex.url}
                  type="button"
                  disabled={phase === 'loading'}
                  onClick={() => submitExample(ex.url)}
                  className="flex items-center justify-between bg-bezel bevel px-3 py-3
                             text-left text-sm text-phosphor-dim hover:text-phosphor disabled:opacity-50"
                >
                  <span>{ex.label}</span>
                  {/* The service, not a track count — counts drift as the
                      playlists are edited and there is no way to keep a
                      hard-coded number honest. The real count shows on the
                      pool screen a moment later. While one is loading it says
                      so here, so the pressed button is the one that reacts. */}
                  <span className="hud text-[11px]">
                    {pendingExample === ex.url ? 'READING…' : ex.source}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <HowToPlay />

          <p className="mt-6 text-center text-xs text-phosphor-dim">
            <Link href="/artists" className="underline hover:text-phosphor">
              or pick artists instead
            </Link>
          </p>
        </>
      )}

      {error && (
        <div className="mt-4">
          <ErrorPanel title={error.title} detail={error.detail} onDismiss={clearError} />
        </div>
      )}

      {/* Pool preview: name, cover, and track count before starting (§8). */}
      {pool && (
        <section className="flex flex-col gap-4">
          <div className="panel flex items-center gap-4 p-4">
            {pool.art && (
              // eslint-disable-next-line @next/next/no-img-element -- remote CDN art
              <img src={pool.art} alt="" width={80} height={80} className="h-20 w-20 shrink-0 object-cover" />
            )}
            <div className="min-w-0">
              <p className="truncate text-base text-phosphor">{pool.name}</p>
              <p className="hud text-[11px] text-phosphor-dim">{pool.tracks.length} TRACKS</p>
            </div>
          </div>

          {pool.warning && (
            <p
              className={`text-xs ${
                pool.tracks.length < SMALL_POOL_WARNING ? 'text-magenta' : 'text-phosphor-dim'
              }`}
            >
              {pool.warning}
            </p>
          )}

          <div className="flex flex-col gap-2">
            {(
              [
                ['endless', 'ENDLESS', 'One song at a time, forever.'],
                ['set', 'SET OF 5', 'Five songs, cumulative score.'],
                ['daily', 'DAILY', 'Same song for everyone on this playlist today.'],
              ] as const
            ).map(([mode, label, blurb]) => (
              <button
                key={mode}
                type="button"
                onClick={() => start(mode)}
                className="flex flex-col items-start bg-bezel bevel px-4 py-3 text-left
                           hover:bg-phosphor-ghost/20"
              >
                <span className="hud flex w-full items-baseline justify-between gap-2 text-xs text-phosphor">
                  {label}
                  {/* Daily is one song per day; say so before the click rather
                      than after. */}
                  {mode === 'daily' && dailyDone && (
                    <span className="text-[11px] text-phosphor-dim">PLAYED TODAY</span>
                  )}
                </span>
                <span className="text-xs text-phosphor-dim">{blurb}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={reset}
            className="hud inline-flex min-h-11 items-center self-start text-[11px] text-phosphor-dim
                       hover:text-phosphor"
          >
            ← CHANGE PLAYLIST
          </button>
        </section>
      )}
    </Shell>
  );
}
