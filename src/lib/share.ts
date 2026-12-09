import { MAX_GUESSES, SET_LENGTH } from './config';
import type { GameMode, GuessOutcome } from './types';

/** Emoji grid share card (§7). */

const GLYPH = {
  skip: '⬜',
  wrong: '🟥',
  correct: '🟩',
  unused: '⬛',
} as const;

export interface ShareInput {
  poolName: string;
  mode: GameMode;
  guesses: { outcome: 'wrong' | 'skip' | 'correct' }[];
  won: boolean;
}

export function buildShareText({ poolName, mode, guesses, won }: ShareInput): string {
  const grid = row(guesses.map((g) => g.outcome));

  const score = won ? `${guesses.length}/${MAX_GUESSES}` : `X/${MAX_GUESSES}`;
  const label = mode === 'daily' ? 'daily' : mode === 'set' ? 'set of 5' : 'playlist';

  return `SONGDLE · ${label} "${poolName}" · ${score}\n${grid}`;
}

/** One row of six glyphs, padded out with unused slots. */
function row(outcomes: GuessOutcome[]): string {
  return Array.from({ length: MAX_GUESSES }, (_, i) =>
    outcomes[i] ? GLYPH[outcomes[i]] : GLYPH.unused,
  ).join('');
}

/**
 * Share card for a finished set of 5 — one row per song.
 *
 * The set summary is the most shareable result in the game and was the one
 * screen with no way to copy it. Built from the per-song outcome grids rather
 * than `setScores`, which keeps only a slot count and cannot draw a grid.
 */
export function buildSetShareText({
  poolName,
  grids,
}: {
  poolName: string;
  grids: GuessOutcome[][];
}): string {
  const solved = grids.filter((g) => g.includes('correct')).length;
  const header = `SONGDLE · set of 5 "${poolName}" · ${solved}/${SET_LENGTH}`;
  return [header, ...grids.map(row)].join('\n');
}

/**
 * Copy to clipboard, falling back to a hidden textarea where the async
 * Clipboard API is unavailable (older Safari, and any non-secure origin).
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }

  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}
