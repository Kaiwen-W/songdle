'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { stripDiacritics } from '@/lib/match';
import type { ClientTrack } from '@/lib/client-types';

/**
 * Guess input with autocomplete, plus SKIP (§10.4).
 *
 * Guesses are constrained to the round's pool — no free-text matching and no
 * typo handling. That constraint is what makes the game playable rather than
 * infuriating (§7), and it is also why the server can compare by track key.
 *
 * Unplayable tracks stay in the list: a player who knows the playlist will
 * reasonably try to guess them, and silently vanishing entries are confusing
 * (§4).
 */

const MAX_SUGGESTIONS = 8;
const DEBOUNCE_MS = 120;

/** Lowercase and strip accents so "Beyoncé" is reachable by typing "beyonce". */
const fold = (s: string) => stripDiacritics(s).toLowerCase();

interface Ranked {
  track: ClientTrack;
  rank: number;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Exact prefix matches rank first, then word-start, then anywhere (§7).
 *
 * The scan is deliberately exhaustive. It used to stop after 65 candidates,
 * which broke the ranking: candidates accumulate in POOL order but are sorted
 * afterwards, so a title-prefix match further down the pool was never seen and
 * the sort had nothing to promote — a song that is in the pool could be
 * unreachable from the guess box. Scanning all 500 entries is a few string
 * comparisons behind a 120ms debounce, i.e. sub-millisecond; the early exit
 * bought nothing and cost correctness.
 */
function rankTracks(tracks: ClientTrack[], query: string): ClientTrack[] {
  const q = fold(query.trim());
  if (!q) return [];

  // Compiled once per query, not once per track. `\b` never matches a query
  // starting with punctuation, so that branch degrades to the `includes` case.
  const wordStart = new RegExp(`\\b${escapeRe(q)}`);

  const out: Ranked[] = [];
  for (const track of tracks) {
    const title = fold(track.title);
    const artist = fold(track.artist);
    const combined = `${title} ${artist}`;

    let rank: number;
    if (title.startsWith(q)) rank = 0;
    else if (artist.startsWith(q)) rank = 1;
    else if (wordStart.test(combined)) rank = 2;
    else if (combined.includes(q)) rank = 3;
    else continue;

    out.push({ track, rank });
  }

  return out
    .sort((a, b) => a.rank - b.rank || a.track.title.localeCompare(b.track.title))
    .slice(0, MAX_SUGGESTIONS)
    .map((r) => r.track);
}

export function GuessRow({
  tracks,
  onGuess,
  onSkip,
}: {
  tracks: ClientTrack[];
  onGuess: (track: ClientTrack) => void;
  onSkip: () => void;
}) {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(query);
      // Reset the highlight alongside the results rather than in a second
      // effect keyed on `debounced`, which would cascade an extra render.
      setActive(0);
    }, DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);

  const suggestions = useMemo(() => rankTracks(tracks, debounced), [tracks, debounced]);

  // Close the dropdown on an outside click.
  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  function choose(track: ClientTrack) {
    onGuess(track);
    setQuery('');
    setDebounced('');
    setOpen(false);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open || !suggestions.length) {
      if (e.key === 'Enter') e.preventDefault();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (a + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (a - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(suggestions[active]);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  }

  const listId = 'guess-suggestions';

  return (
    <div ref={rootRef} className="relative flex w-full gap-2">
      <div className="relative flex-1">
        <input
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="TYPE A SONG OR ARTIST"
          autoComplete="off"
          role="combobox"
          aria-expanded={open && suggestions.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && suggestions.length ? `sug-${active}` : undefined}
          className="h-11 w-full bg-bezel bevel-inset px-3 text-sm text-phosphor
                     placeholder:text-phosphor-dim placeholder:text-xs"
        />

        {open && suggestions.length > 0 && (
          <ul
            id={listId}
            role="listbox"
            className="absolute bottom-full z-20 mb-1 max-h-64 w-full overflow-y-auto
                       bg-bezel border-3 border-phosphor-ghost"
            style={{ borderWidth: 'var(--bevel)' }}
          >
            {suggestions.map((track, i) => (
              <li
                key={track.key}
                id={`sug-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => {
                  // mousedown, not click: the input's blur would close the list first.
                  e.preventDefault();
                  choose(track);
                }}
                className={[
                  'cursor-pointer px-3 py-2 text-sm',
                  i === active ? 'bg-phosphor-ghost/40 text-phosphor' : 'text-phosphor-dim',
                ].join(' ')}
              >
                {/* Song titles keep real casing — this is not the place for texture. */}
                <span className="block truncate">{track.title}</span>
                <span className="block truncate text-xs text-phosphor-dim/80">{track.artist}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <button
        type="button"
        onClick={onSkip}
        className="hud h-11 shrink-0 bg-bezel bevel px-4 text-xs text-phosphor-dim
                   hover:text-phosphor"
      >
        SKIP
      </button>
    </div>
  );
}
