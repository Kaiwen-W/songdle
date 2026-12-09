'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { matchAlbumToPool } from '@/lib/album-match';
import type { ClientAlbum, ClientAlbumTrack, ClientTrack } from '@/lib/client-types';

/**
 * In-round album lookup: search any album, read its tracklist, and guess
 * straight from it.
 *
 * The pool constraint (§7) still holds — only tracks that are also in the pool
 * are selectable; the rest are shown dimmed so the player can see the whole
 * album and why a song they know cannot be picked.
 */

const DEBOUNCE_MS = 220;

interface OpenAlbum {
  album: ClientAlbum;
  tracks: ClientAlbumTrack[] | null;
  failed: boolean;
}

export function AlbumLookup({
  tracks,
  guessedKeys,
  onGuess,
}: {
  tracks: ClientTrack[];
  guessedKeys: string[];
  onGuess: (track: ClientTrack) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ClientAlbum[]>([]);
  const [searchFailed, setSearchFailed] = useState(false);
  /** The last query a search actually completed for. */
  const [searched, setSearched] = useState('');
  const [open, setOpen] = useState<OpenAlbum | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Debounced album search. Same shape as the artist picker: all setState
  // happens inside the timer, never synchronously in the effect body.
  useEffect(() => {
    const q = query.trim();
    let stale = false;
    const t = setTimeout(async () => {
      if (!q) {
        setResults([]);
        setSearchFailed(false);
        setSearched('');
        return;
      }
      try {
        const res = await fetch(`/api/albums?q=${encodeURIComponent(q)}`);
        const body = await res.json();
        if (!res.ok) throw new Error('search failed');
        if (stale) return;
        setResults(body.albums ?? []);
        setSearchFailed(false);
      } catch {
        if (stale) return;
        setResults([]);
        setSearchFailed(true);
      } finally {
        if (!stale) setSearched(q);
      }
    }, DEBOUNCE_MS);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [query]);

  const trimmedQuery = query.trim();
  const searching = trimmedQuery !== '' && trimmedQuery !== searched;

  async function openAlbum(album: ClientAlbum) {
    setOpen({ album, tracks: null, failed: false });
    try {
      const res = await fetch(`/api/albums/${encodeURIComponent(album.id)}`);
      const body = await res.json();
      if (!res.ok) throw new Error('album failed');
      // Ignore a late response for an album the player has already left.
      setOpen((cur) => (cur?.album.id === album.id ? { album, tracks: body.tracks ?? [], failed: false } : cur));
    } catch {
      setOpen((cur) => (cur?.album.id === album.id ? { album, tracks: null, failed: true } : cur));
    }
  }

  const albumTracks = open?.tracks;
  const matched = useMemo(
    () => (albumTracks ? matchAlbumToPool(albumTracks, tracks) : []),
    [albumTracks, tracks],
  );
  const guessed = useMemo(() => new Set(guessedKeys), [guessedKeys]);

  if (!expanded) {
    return (
      <button
        type="button"
        onClick={() => {
          setExpanded(true);
          // Focus after the input mounts.
          setTimeout(() => inputRef.current?.focus(), 0);
        }}
        className="hud self-start text-[11px] text-phosphor-dim underline-offset-4 hover:text-phosphor hover:underline"
      >
        + LOOK UP AN ALBUM
      </button>
    );
  }

  return (
    <section className="flex flex-col gap-3 bg-bezel bevel p-3" aria-label="Album lookup">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor="album-search" className="hud text-[11px] text-phosphor">
          ALBUM LOOKUP
        </label>
        <button
          type="button"
          onClick={() => setExpanded(false)}
          className="hud text-[11px] text-phosphor-dim hover:text-phosphor"
        >
          CLOSE ×
        </button>
      </div>

      {!open && (
        <>
          <input
            ref={inputRef}
            id="album-search"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="SEARCH AN ALBUM"
            autoComplete="off"
            className="h-11 w-full bg-void bevel-inset px-3 text-sm text-phosphor
                       placeholder:text-xs placeholder:text-phosphor-dim"
          />

          {searching && <p className="hud text-[11px] text-phosphor-dim">SEARCHING…</p>}
          {!searching && searchFailed && (
            <p className="text-xs text-magenta">
              Album search is not responding. Check your connection and try again.
            </p>
          )}
          {!searching && !searchFailed && searched && results.length === 0 && (
            <p className="text-xs text-phosphor-dim">No albums match “{searched}”.</p>
          )}

          {results.length > 0 && (
            <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto">
              {results.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    onClick={() => openAlbum(a)}
                    className="flex w-full items-center gap-3 px-2 py-2 text-left hover:bg-phosphor-ghost/20"
                  >
                    {a.art ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={a.art} alt="" className="h-10 w-10 shrink-0" />
                    ) : (
                      <span className="h-10 w-10 shrink-0 bg-void" />
                    )}
                    <span className="min-w-0">
                      <span className="block truncate text-sm text-phosphor">{a.title}</span>
                      <span className="block truncate text-xs text-phosphor-dim">
                        {a.artist}
                        {a.trackCount ? ` · ${a.trackCount} tracks` : ''}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {open && (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => setOpen(null)}
            className="hud self-start text-[11px] text-phosphor-dim hover:text-phosphor"
          >
            ← BACK TO RESULTS
          </button>
          <div className="min-w-0">
            <p className="truncate text-sm text-phosphor">{open.album.title}</p>
            <p className="truncate text-xs text-phosphor-dim">{open.album.artist}</p>
          </div>

          {!open.tracks && !open.failed && <p className="hud text-[11px] text-phosphor-dim">LOADING…</p>}
          {open.failed && <p className="text-xs text-magenta">This album could not be loaded. Try another.</p>}

          {open.tracks && open.tracks.length === 0 && (
            <p className="text-xs text-phosphor-dim">This album has no tracks listed.</p>
          )}

          {open.tracks && open.tracks.length > 0 && (
            <ol className="flex max-h-72 flex-col overflow-y-auto">
              {open.tracks.map((t, i) => {
                const poolTrack = matched[i];
                const spent = poolTrack != null && guessed.has(poolTrack.key);
                const label = (
                  <>
                    <span className="w-6 shrink-0 text-right text-xs text-phosphor-dim/70">{t.position}</span>
                    <span className="min-w-0 flex-1 truncate">{t.title}</span>
                  </>
                );

                if (poolTrack && !spent) {
                  return (
                    <li key={i}>
                      <button
                        type="button"
                        onClick={() => onGuess(poolTrack)}
                        className="flex w-full items-baseline gap-3 px-2 py-2 text-left text-sm text-phosphor
                                   hover:bg-phosphor-ghost/40"
                      >
                        {label}
                        <span className="hud shrink-0 text-[11px] text-phosphor">GUESS</span>
                      </button>
                    </li>
                  );
                }

                return (
                  <li
                    key={i}
                    className={[
                      'flex items-baseline gap-3 px-2 py-2 text-sm',
                      spent ? 'text-phosphor-dim/45 line-through' : 'text-phosphor-dim/60',
                    ].join(' ')}
                  >
                    {label}
                    <span className="hud shrink-0 text-[11px] text-phosphor-dim/60 no-underline">
                      {spent ? 'GUESSED' : 'NOT IN PLAYLIST'}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}
