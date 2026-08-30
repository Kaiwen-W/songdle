'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Shell, ErrorPanel } from '@/components/Shell';
import { useGame } from '@/store/game';
import type { ArtistDepth } from '@/lib/types';
import type { ApiError, ClientPool } from '@/lib/client-types';

/**
 * Artist picker with depth choice (§8).
 *
 * Deep pools are built one artist per request with a visible progress
 * indicator, rather than in a single long-running handler that would exceed a
 * serverless function timeout.
 */

const MAX_ARTISTS = 10;

/** One honest line each, covering difficulty and load time (§8). */
const DEPTHS: { id: ArtistDepth; label: string; blurb: string }[] = [
  { id: 'hits', label: 'HITS', blurb: 'Top tracks only. Mainstream and forgiving. Builds instantly.' },
  { id: 'albums', label: 'ALBUMS', blurb: 'Studio album tracks, no singles. Harder. Takes a few seconds per artist.' },
  { id: 'deep', label: 'DEEP', blurb: 'Everything, singles included. For real fans. Slow to build.' },
];

interface Artist {
  id: string;
  name: string;
  art?: string;
}

export default function ArtistsPage() {
  const router = useRouter();
  const { setPool } = useGame();

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Artist[]>([]);
  const [picked, setPicked] = useState<Artist[]>([]);
  const [depth, setDepth] = useState<ArtistDepth>('hits');
  const [progress, setProgress] = useState<{ done: number; total: number; artist: string } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  // Debounced artist search.
  useEffect(() => {
    const q = query.trim();
    const t = setTimeout(async () => {
      // Clearing happens inside the timer too, so the effect body never calls
      // setState synchronously.
      if (!q) {
        setResults([]);
        return;
      }
      try {
        const res = await fetch(`/api/artists?q=${encodeURIComponent(q)}`);
        const body = await res.json();
        if (res.ok) setResults(body.artists ?? []);
      } catch {
        /* transient search failure just leaves the previous results */
      }
    }, 220);
    return () => clearTimeout(t);
  }, [query]);

  async function build() {
    if (!picked.length) return;
    setError(null);

    try {
      // One artist per request; the loop is what keeps each call short (§8).
      for (let i = 0; i < picked.length; i++) {
        setProgress({ done: i, total: picked.length, artist: picked[i].name });
        const res = await fetch('/api/pool/artists', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            artists: picked.map((a) => ({ id: a.id, name: a.name })),
            depth,
            source: 'dz',
            index: i,
          }),
        });
        const body = await res.json();
        if (!res.ok) throw body as ApiError;

        if (body.done) {
          setPool(body.pool as ClientPool);
          router.push('/');
          return;
        }
      }
      // Falling out of the loop means the last step did not report `done`.
      // Without this the button would simply appear to do nothing.
      throw {
        error: 'upstream',
        title: 'BUILD DID NOT FINISH',
        detail: 'The pool never completed. Try again.',
      } satisfies ApiError;
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setProgress(null);
    }
  }

  const atCap = picked.length >= MAX_ARTISTS;

  return (
    <Shell>
      <div className="flex flex-col gap-5">
        <div>
          <label htmlFor="artist" className="hud text-xs text-phosphor">
            SELECT ARTISTS
          </label>
          <input
            id="artist"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="SEARCH AN ARTIST"
            autoComplete="off"
            className="mt-2 h-12 w-full bg-bezel bevel-inset px-3 text-sm text-phosphor
                       placeholder:text-xs placeholder:text-phosphor-dim"
          />
        </div>

        {picked.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {picked.map((a) => (
              <button
                key={a.id}
                type="button"
                onClick={() => setPicked((p) => p.filter((x) => x.id !== a.id))}
                className="flex items-center gap-2 bg-bezel bevel px-2 py-1 text-xs text-phosphor"
              >
                {a.name}
                <span aria-hidden className="text-magenta">
                  ×
                </span>
                <span className="sr-only">Remove {a.name}</span>
              </button>
            ))}
          </div>
        )}

        {results.length > 0 && (
          <ul className="flex flex-col gap-1">
            {results
              .filter((r) => !picked.some((p) => p.id === r.id))
              .map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    disabled={atCap}
                    onClick={() => {
                      setPicked((p) => [...p, a]);
                      setQuery('');
                      setResults([]);
                    }}
                    className="flex w-full items-center gap-3 bg-bezel px-3 py-2 text-left
                               text-sm text-phosphor-dim hover:text-phosphor disabled:opacity-40"
                  >
                    {a.art && (
                      // eslint-disable-next-line @next/next/no-img-element -- remote CDN art
                      <img src={a.art} alt="" width={32} height={32} className="h-8 w-8 shrink-0 object-cover" />
                    )}
                    <span className="truncate">{a.name}</span>
                  </button>
                </li>
              ))}
          </ul>
        )}

        {atCap && <p className="text-xs text-phosphor-dim">Maximum {MAX_ARTISTS} artists.</p>}

        <fieldset className="flex flex-col gap-2">
          <legend className="hud mb-2 text-xs text-phosphor">POOL DEPTH</legend>
          {DEPTHS.map((d) => (
            <label
              key={d.id}
              className={`flex cursor-pointer flex-col bg-bezel px-3 py-2 ${
                depth === d.id ? 'bevel' : 'border border-phosphor-ghost/50'
              }`}
            >
              <span className="flex items-center gap-2">
                <input
                  type="radio"
                  name="depth"
                  value={d.id}
                  checked={depth === d.id}
                  onChange={() => setDepth(d.id)}
                  className="accent-phosphor"
                />
                <span className="hud text-xs text-phosphor">{d.label}</span>
              </span>
              <span className="mt-1 text-xs text-phosphor-dim">{d.blurb}</span>
            </label>
          ))}
        </fieldset>

        {error && <ErrorPanel title={error.title} detail={error.detail} onDismiss={() => setError(null)} />}

        {progress ? (
          <div className="panel p-4">
            <p className="hud text-xs text-phosphor">
              BUILDING {progress.done + 1}/{progress.total}
            </p>
            <p className="mt-1 truncate text-sm text-phosphor-dim">{progress.artist}</p>
            <div className="mt-3 h-2 w-full bg-phosphor-ghost/30">
              <div
                className="h-full bg-phosphor transition-all"
                style={{ width: `${((progress.done + 1) / progress.total) * 100}%` }}
              />
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={build}
            disabled={!picked.length}
            className="hud bg-phosphor px-4 py-4 text-sm text-void hover:bg-phosphor-dim
                       disabled:bg-phosphor-ghost disabled:text-void/60"
          >
            BUILD POOL
          </button>
        )}
      </div>
    </Shell>
  );
}
