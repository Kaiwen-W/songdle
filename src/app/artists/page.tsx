'use client';

import { useEffect, useRef, useState } from 'react';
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
  /** Search has three outcomes besides results, and each needs saying. */
  const [searchFailed, setSearchFailed] = useState(false);
  /** The last query a search actually completed for. */
  const [searched, setSearched] = useState('');
  const abort = useRef<AbortController | null>(null);

  // Debounced artist search.
  useEffect(() => {
    const q = query.trim();
    const t = setTimeout(async () => {
      // Clearing happens inside the timer too, so the effect body never calls
      // setState synchronously.
      if (!q) {
        setResults([]);
        setSearchFailed(false);
        setSearched('');
        return;
      }
      try {
        const res = await fetch(`/api/artists?q=${encodeURIComponent(q)}`);
        const body = await res.json();
        // A failed search used to leave the *previous* artist's results on
        // screen, which reads as the box being stuck rather than as an error.
        if (!res.ok) throw new Error('search failed');
        setResults(body.artists ?? []);
        setSearchFailed(false);
      } catch {
        setResults([]);
        setSearchFailed(true);
      } finally {
        setSearched(q);
      }
    }, 220);

    return () => clearTimeout(t);
  }, [query]);

  // Derived, not stored: "in flight" is exactly "the box says something the
  // last completed search didn't cover". Storing it would mean a setState in
  // the effect body, which is the cascading-render pattern this file avoids.
  const trimmedQuery = query.trim();
  const searching = trimmedQuery !== '' && trimmedQuery !== searched;

  async function build() {
    if (!picked.length) return;
    setError(null);

    // DEEP across ten artists is the slowest path in the app and had no way
    // out once started.
    const controller = new AbortController();
    abort.current = controller;

    try {
      // One artist per request; the loop is what keeps each call short (§8).
      for (let i = 0; i < picked.length; i++) {
        setProgress({ done: i, total: picked.length, artist: picked[i].name });
        const res = await fetch('/api/pool/artists', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          signal: controller.signal,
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
      // A cancel is the player's own doing, not a failure to report.
      if (!(e instanceof DOMException && e.name === 'AbortError')) setError(e as ApiError);
    } finally {
      abort.current = null;
      setProgress(null);
    }
  }

  const atCap = picked.length >= MAX_ARTISTS;

  return (
    <Shell footer>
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

        {/* Searching, nothing found, and search-is-broken are three different
            things, and the screen used to render all three as blankness. */}
        {searching && <p className="hud text-[11px] text-phosphor-dim">SEARCHING…</p>}

        {!searching && searchFailed && (
          <p className="text-xs text-magenta">
            Artist search is not responding. Check your connection and try again.
          </p>
        )}

        {!searching && !searchFailed && searched && results.length === 0 && (
          <p className="text-xs text-phosphor-dim">No artists match “{searched}”.</p>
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
            <button
              type="button"
              onClick={() => abort.current?.abort()}
              className="hud mt-3 min-h-11 bg-bezel bevel px-3 py-2 text-[11px] text-phosphor-dim
                         hover:text-magenta"
            >
              CANCEL
            </button>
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
