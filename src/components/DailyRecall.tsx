'use client';

import { useEffect, useState } from 'react';
import { buildShareText } from '@/lib/share';
import { useCopyFeedback } from '@/lib/use-copy';
import { formatCountdown, msUntilNextUtcDay } from '@/lib/date';
import { sourceName, trackUrl } from '@/lib/links';
import type { DailyRecord } from '@/lib/daily';
import type { Source } from '@/lib/types';

/**
 * Shown instead of a new round when today's daily is already finished.
 *
 * `POST /api/round` happily mints a second round against the same day-seeded
 * answer, so without this the daily could be replayed once known — and every
 * replay recorded a result, inflating played, won, and the streak. The server
 * cannot police it: there are no accounts, so it does not know who is asking.
 *
 * The player still gets their grid and a working COPY SCORE, so coming back to
 * share a result is not punished.
 */
export function DailyRecall({ record, onNewGame }: { record: DailyRecord; onNewGame: () => void }) {
  const [remaining, setRemaining] = useState(() => msUntilNextUtcDay());

  // Coarse ticks: the readout is in whole minutes, so a per-second timer would
  // repaint sixty times for every change.
  useEffect(() => {
    const t = setInterval(() => setRemaining(msUntilNextUtcDay()), 30_000);
    return () => clearInterval(t);
  }, []);

  const shareText = buildShareText({
    poolName: record.poolName,
    mode: 'daily',
    guesses: record.outcomes.map((outcome) => ({ outcome })),
    won: record.won,
  });

  const { copied, copy } = useCopyFeedback(shareText);

  return (
    <section className="panel flex flex-col gap-4 p-5" aria-live="polite">
      <h2 className={`hud fringe text-lg ${record.won ? 'text-phosphor' : 'text-magenta'}`}>
        TODAY’S DAILY — DONE
      </h2>

      {record.title && (
        <div className="flex items-center gap-4">
          {record.art && (
            // eslint-disable-next-line @next/next/no-img-element -- remote CDN art
            <img
              src={record.art}
              alt=""
              width={72}
              height={72}
              className="h-18 w-18 shrink-0 border-3 border-phosphor-ghost object-cover"
              // borderWidth stays inline: the unlayered .bevel/border rules in
              // globals.css beat the utility, same as in RoundResult.
              style={{ borderWidth: 'var(--bevel)' }}
            />
          )}
          <div className="min-w-0">
            <p className="truncate text-base text-phosphor">{record.title}</p>
            <p className="truncate text-sm text-phosphor-dim">{record.artist}</p>
            {record.source && record.trackId && (
              <a
                href={trackUrl(record.source as Source, record.trackId)}
                target="_blank"
                rel="noopener noreferrer"
                className="hud mt-2 inline-flex min-h-11 items-center text-[11px] text-phosphor-dim
                           underline hover:text-phosphor"
              >
                OPEN IN {sourceName(record.source as Source)} ↗
              </a>
            )}
          </div>
        </div>
      )}

      <pre className="w-full overflow-x-auto whitespace-pre-wrap wrap-break-word bg-void p-3 text-center text-sm text-phosphor">
        {shareText}
      </pre>

      <p className="hud text-center text-[11px] text-phosphor-dim">
        NEXT DAILY IN {formatCountdown(remaining)}
      </p>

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
