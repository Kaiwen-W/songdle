import { MAX_GUESSES } from './config';
import type { GameMode } from './types';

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
  const grid = Array.from({ length: MAX_GUESSES }, (_, i) => {
    const g = guesses[i];
    return g ? GLYPH[g.outcome] : GLYPH.unused;
  }).join('');

  const score = won ? `${guesses.length}/${MAX_GUESSES}` : `X/${MAX_GUESSES}`;
  const label = mode === 'daily' ? 'daily' : mode === 'set' ? 'set of 5' : 'playlist';

  return `SONGDLE · ${label} "${poolName}" · ${score}\n${grid}`;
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
