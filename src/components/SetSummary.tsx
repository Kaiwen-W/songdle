'use client';

import { SET_LENGTH } from '@/lib/config';
import { buildSetShareText } from '@/lib/share';
import { useCopyFeedback } from '@/lib/use-copy';
import type { GuessOutcome } from '@/lib/types';

/**
 * End of a set of 5.
 *
 * Its own component so the copy-feedback hook has somewhere unconditional to
 * live — on the play screen this render sits behind an early return, and hooks
 * cannot go there.
 */
export function SetSummary({
  poolName,
  scores,
  grids,
  onNewGame,
}: {
  poolName: string;
  scores: number[];
  grids: GuessOutcome[][];
  onNewGame: () => void;
}) {
  const shareText = buildSetShareText({ poolName, grids });
  const { copied, copy } = useCopyFeedback(shareText);
  const solved = scores.filter((s) => s > 0).length;

  return (
    <section className="panel flex flex-col gap-4 p-5">
      <h2 className="hud fringe text-lg text-phosphor">SET COMPLETE</h2>
      <p className="text-sm text-phosphor-dim">
        {solved} of {SET_LENGTH} solved on “{poolName}”.
      </p>

      <ol className="flex flex-col gap-1 text-sm">
        {scores.map((s, i) => (
          <li key={i} className="flex justify-between border-b border-phosphor-ghost/40 py-1">
            <span className="text-phosphor-dim">Song {i + 1}</span>
            <span className={s > 0 ? 'text-phosphor' : 'text-magenta'}>
              {s > 0 ? `${s}/6` : 'missed'}
            </span>
          </li>
        ))}
      </ol>

      {/* The set summary is the most shareable result in the game and was the
          one screen with no way to copy it. */}
      <pre className="w-full overflow-x-auto whitespace-pre-wrap wrap-break-word bg-void p-3 text-center text-sm text-phosphor">
        {shareText}
      </pre>

      <div className="flex flex-col gap-2 sm:flex-row">
        <button
          type="button"
          onClick={copy}
          className="hud min-h-11 flex-1 bg-bezel bevel px-4 py-3 text-xs text-phosphor
                     hover:bg-phosphor-ghost/20"
        >
          {copied ? 'COPIED' : 'COPY SCORE'}
        </button>
        <button
          type="button"
          onClick={onNewGame}
          className="hud min-h-11 flex-1 bg-phosphor px-4 py-3 text-xs text-void hover:bg-phosphor-dim"
        >
          NEW GAME
        </button>
      </div>
    </section>
  );
}
