'use client';

import { MAX_GUESSES } from '@/lib/config';
import type { ClientRound } from '@/lib/client-types';

/**
 * The guess slot stack (§10.1): six full-width rows.
 *
 * Filled rows show SKIPPED or the wrong title, dimmer. Unfilled rows are
 * hairline-outlined and empty. The current row is subtly highlighted.
 *
 * Spent rows use --phosphor-dim, never --phosphor-ghost: the ghost tone is what
 * decayed phosphor *looks* like, but at 2.9:1 it fails AA and would make every
 * spent row unreadable. Ghost is used for the hairline borders only.
 */
export function GuessSlots({ round }: { round: ClientRound | null }) {
  const guesses = round?.guesses ?? [];
  const current = round?.status === 'in-progress' ? guesses.length : -1;

  return (
    <ol className="flex w-full flex-col gap-[3px]" aria-label="Guesses">
      {Array.from({ length: MAX_GUESSES }, (_, i) => {
        const g = guesses[i];
        const isCurrent = i === current;

        return (
          <li
            key={i}
            className={[
              // h-9 below sm: six 44px rows plus the play button, reveal bar,
              // and guess row overflowed a 667px viewport, pushing the guess
              // input — the primary interaction — below the fold every round.
              'flex h-9 sm:h-11 items-center gap-3 px-3 border',
              g ? 'bg-bezel border-phosphor-ghost' : 'border-phosphor-ghost/60',
              isCurrent ? 'bg-bezel/60 border-phosphor-dim' : '',
            ].join(' ')}
          >
            <span className="hud text-[11px] text-phosphor-dim w-4 shrink-0" aria-hidden>
              {i + 1}
            </span>

            {g ? (
              <span
                className={[
                  'truncate text-sm',
                  g.outcome === 'correct' ? 'text-phosphor' : 'text-phosphor-dim',
                ].join(' ')}
              >
                {g.outcome === 'skip' ? (
                  <span className="hud text-xs">SKIPPED</span>
                ) : (
                  g.label ?? '—'
                )}
              </span>
            ) : (
              <span aria-hidden className="text-sm text-phosphor-dim">{isCurrent ? '▸' : ''}</span>
            )}

            {g?.outcome === 'correct' && (
              <span className="hud ml-auto text-xs text-phosphor shrink-0">CORRECT</span>
            )}
            {g?.outcome === 'wrong' && (
              <span className="hud ml-auto text-xs text-magenta shrink-0">NO MATCH</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
