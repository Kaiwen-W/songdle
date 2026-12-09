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
  guessedKeys,
  onGuess,
  onSkip,
}: {
  tracks: ClientTrack[];
  /** Keys already spent this round; kept in the list but not selectable. */
  guessedKeys: string[];
  onGuess: (track: ClientTrack) => void;
  onSkip: () => void;
}) {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  /**
   * Focus the guess box when a round starts — the parent keys this component on
   * the round id, so mounting *is* "a new round".
   *
   * Desktop only. On a phone, focusing raises the keyboard over the play button
   * before the player has heard anything.
   */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!window.matchMedia('(min-width: 640px)').matches) return;
    inputRef.current?.focus();
  }, []);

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

  const guessed = useMemo(() => new Set(guessedKeys), [guessedKeys]);
  const isGuessed = (t: ClientTrack) => guessed.has(t.key);

  /**
   * The highlight must never rest on an unselectable row, or Enter does nothing
   * and the box looks broken. Derived rather than stored: `active` is reset to 0
   * when results change, and index 0 may well be a song already guessed.
   */
  const firstSelectable = suggestions.findIndex((t) => !isGuessed(t));
  const activeIndex =
    suggestions[active] && !isGuessed(suggestions[active]) ? active : firstSelectable;

  // Close the dropdown on an outside click.
  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  function choose(track: ClientTrack) {
    // Guarded here rather than only at the call sites, so every path into a
    // selection — mouse, Enter — goes through one check.
    if (isGuessed(track)) return;
    onGuess(track);
    setQuery('');
    setDebounced('');
    setOpen(false);
  }

  /** Move the highlight, stepping over rows that cannot be chosen. */
  function step(delta: number) {
    if (firstSelectable === -1) return;
    let i = activeIndex;
    for (let n = 0; n < suggestions.length; n++) {
      i = (i + delta + suggestions.length) % suggestions.length;
      if (!isGuessed(suggestions[i])) break;
    }
    setActive(i);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open || !suggestions.length) {
      if (e.key === 'Enter') e.preventDefault();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      step(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      step(-1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIndex >= 0) choose(suggestions[activeIndex]);
    } else if (e.key === 'Escape') {
      setOpen(false);
    }
  }

  const listId = 'guess-suggestions';

  return (
    <div ref={rootRef} className="relative flex w-full gap-2">
      <div className="relative flex-1">
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          // Names the constraint. Guesses are limited to the pool, so a player
          // typing a correct-but-absent song otherwise gets silence and no
          // explanation of why.
          placeholder="TYPE A SONG FROM THIS PLAYLIST"
          autoComplete="off"
          role="combobox"
          aria-expanded={open && suggestions.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            open && suggestions.length && activeIndex >= 0 ? `sug-${activeIndex}` : undefined
          }
          className="h-11 w-full bg-bezel bevel-inset px-3 text-sm text-phosphor
                     placeholder:text-phosphor-dim placeholder:text-xs"
        />

        {/*
          The empty result is a state, not an absence. Rendering nothing here
          left a player who typed a song outside the pool with no dropdown and
          no message — indistinguishable from the input being broken.
        */}
        {open && debounced.trim().length > 0 && suggestions.length === 0 && (
          <div
            className="absolute bottom-full z-20 mb-1 w-full bg-bezel px-3 py-3 text-xs
                       text-phosphor-dim"
            style={{ border: 'var(--bevel) solid var(--phosphor-ghost)' }}
            role="status"
          >
            NO SONG IN THIS PLAYLIST MATCHES “{debounced.trim()}”.
          </div>
        )}

        {open && suggestions.length > 0 && (
          <ul
            id={listId}
            role="listbox"
            className="absolute bottom-full z-20 mb-1 max-h-64 w-full overflow-y-auto
                       bg-bezel border-3 border-phosphor-ghost"
            style={{ borderWidth: 'var(--bevel)' }}
          >
            {suggestions.map((track, i) => {
              // Kept in the list rather than filtered out: a song silently
              // vanishing from a playlist you know is its own confusion, and
              // seeing it struck off confirms you did already try it.
              const spent = isGuessed(track);
              return (
                <li
                  key={track.key}
                  id={`sug-${i}`}
                  role="option"
                  aria-selected={i === activeIndex}
                  aria-disabled={spent || undefined}
                  onMouseEnter={() => !spent && setActive(i)}
                  onMouseDown={(e) => {
                    // mousedown, not click: the input's blur would close the list first.
                    e.preventDefault();
                    choose(track);
                  }}
                  className={[
                    'px-3 py-2 text-sm',
                    spent
                      ? 'cursor-default text-phosphor-dim/45'
                      : i === activeIndex
                        ? 'cursor-pointer bg-phosphor-ghost/40 text-phosphor'
                        : 'cursor-pointer text-phosphor-dim',
                  ].join(' ')}
                >
                  <span className="flex items-baseline justify-between gap-2">
                    {/* Song titles keep real casing — not the place for texture. */}
                    <span className="block truncate">{track.title}</span>
                    {spent && (
                      <span className="hud shrink-0 text-[11px] text-phosphor-dim/60">GUESSED</span>
                    )}
                  </span>
                  <span className="block truncate text-xs text-phosphor-dim/80">{track.artist}</span>
                </li>
              );
            })}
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
