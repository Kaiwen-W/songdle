'use client';

import Link from 'next/link';
import { useState, useSyncExternalStore } from 'react';
import { Shell, ConfirmPanel } from '@/components/Shell';
import { loadStats, loadStatsServer, resetStats, subscribeStats, winRate } from '@/lib/stats';
import { MAX_GUESSES } from '@/lib/config';

/** Stats screen (§10): games played, win rate, streak, guess distribution. */
export default function StatsPage() {
  // localStorage is client-only; the external store hands React a server
  // snapshot first and swaps in the real values without a cascading render.
  const stats = useSyncExternalStore(subscribeStats, loadStats, loadStatsServer);
  const [confirming, setConfirming] = useState(false);

  const peak = Math.max(1, ...stats.distribution);

  return (
    <Shell footer>
      <div className="flex flex-col gap-6">
        <h2 className="hud fringe text-lg text-phosphor">STATS</h2>

        {/* Four zeros and six empty bars read as a broken screen rather than an
            honest "nothing yet". */}
        {stats.played === 0 ? (
          <div className="panel flex flex-col items-start gap-3 p-5">
            <p className="hud text-xs text-phosphor">NO GAMES YET</p>
            <p className="text-sm text-phosphor-dim">
              Play a round and your win rate, streak, and guess distribution show up here.
            </p>
            <Link
              href="/"
              className="hud min-h-11 bg-phosphor px-4 py-3 text-xs text-void hover:bg-phosphor-dim"
            >
              START A GAME
            </Link>
          </div>
        ) : (
          <>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[
                ['PLAYED', stats.played],
                ['WIN %', winRate(stats)],
                ['STREAK', stats.currentStreak],
                ['BEST', stats.maxStreak],
              ].map(([label, value]) => (
                <div key={label as string} className="bg-bezel bevel px-3 py-3 text-center">
                  <dt className="hud text-[11px] text-phosphor-dim">{label}</dt>
                  <dd className="text-xl text-phosphor">{value}</dd>
                </div>
              ))}
            </dl>

            <div>
              <p className="hud mb-2 text-xs text-phosphor">GUESS DISTRIBUTION</p>
              <ol className="flex flex-col gap-1">
                {Array.from({ length: MAX_GUESSES }, (_, i) => {
                  const count = stats.distribution[i] ?? 0;
                  return (
                    <li key={i} className="flex items-center gap-2">
                      <span className="hud w-4 text-[11px] text-phosphor-dim">{i + 1}</span>
                      <div className="h-6 flex-1 bg-phosphor-ghost/20">
                        <div
                          className="flex h-full items-center justify-end bg-phosphor px-2"
                          // Always leave a sliver so a zero row is still a row.
                          style={{ width: `${Math.max((count / peak) * 100, count ? 12 : 4)}%` }}
                        >
                          {count > 0 && <span className="hud text-[11px] text-void">{count}</span>}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>

            {/* An OS dialog in a screen that art-directs its own scanlines was
                the one place the cabinet broke character. */}
            {confirming ? (
              <ConfirmPanel
                title="RESET STATS?"
                detail="Played, win rate, both streaks, and the distribution. This cannot be undone."
                confirmLabel="RESET"
                onConfirm={() => {
                  resetStats();
                  setConfirming(false);
                }}
                onCancel={() => setConfirming(false)}
              />
            ) : (
              <button
                type="button"
                onClick={() => setConfirming(true)}
                className="hud min-h-11 self-start bg-bezel bevel px-3 py-2 text-[11px]
                           text-phosphor-dim hover:text-magenta"
              >
                RESET STATS
              </button>
            )}
          </>
        )}
      </div>
    </Shell>
  );
}
