'use client';

import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useState } from 'react';
import { Shell, ErrorPanel } from '@/components/Shell';
import { useGame } from '@/store/game';
import { SMALL_POOL_WARNING } from '@/lib/config';

/**
 * Landing screen (§8): one prominent input for a playlist link, and nothing
 * that needs explaining. Artist mode sits beneath it as a smaller link.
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

export default function Landing() {
  const router = useRouter();
  const { pool, phase, error, loadPool, clearError, reset } = useGame();
  const [input, setInput] = useState('');

  async function submit(value: string) {
    if (!value.trim()) return;
    await loadPool(value.trim());
  }

  return (
    <Shell>
      {!pool && (
        <>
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
              {phase === 'loading' ? 'READING…' : 'START'}
            </button>
          </form>

          <div className="mt-6">
            <p className="hud mb-2 text-[10px] text-phosphor-dim">OR TRY ONE OF THESE</p>
            <div className="flex flex-col gap-2">
              {EXAMPLES.map((ex) => (
                <button
                  key={ex.url}
                  type="button"
                  disabled={phase === 'loading'}
                  onClick={() => submit(ex.url)}
                  className="flex items-center justify-between bg-bezel bevel px-3 py-3
                             text-left text-sm text-phosphor-dim hover:text-phosphor disabled:opacity-50"
                >
                  <span>{ex.label}</span>
                  {/* The service, not a track count — counts drift as the
                      playlists are edited and there is no way to keep a
                      hard-coded number honest. The real count shows on the
                      pool screen a moment later. */}
                  <span className="hud text-[10px]">{ex.source}</span>
                </button>
              ))}
            </div>
          </div>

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
              <p className="hud text-[10px] text-phosphor-dim">{pool.tracks.length} TRACKS</p>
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
                onClick={() => router.push(`/play?mode=${mode}`)}
                className="flex flex-col items-start bg-bezel bevel px-4 py-3 text-left
                           hover:bg-phosphor-ghost/20"
              >
                <span className="hud text-xs text-phosphor">{label}</span>
                <span className="text-xs text-phosphor-dim">{blurb}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={reset}
            className="hud self-start text-[10px] text-phosphor-dim hover:text-phosphor"
          >
            ← CHANGE PLAYLIST
          </button>
        </section>
      )}
    </Shell>
  );
}
