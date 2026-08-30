'use client';

import { useSyncExternalStore } from 'react';
import { Shell } from '@/components/Shell';
import { loadStats, loadStatsServer, resetStats, subscribeStats, winRate } from '@/lib/stats';
import { MAX_GUESSES } from '@/lib/config';

/** Stats screen (§10): games played, win rate, streak, guess distribution. */
export default function StatsPage() {
  // localStorage is client-only; the external store hands React a server
  // snapshot first and swaps in the real values without a cascading render.
  const stats = useSyncExternalStore(subscribeStats, loadStats, loadStatsServer);

  const peak = Math.max(1, ...stats.distribution);

  return (
    <Shell>
      <div className="flex flex-col gap-6">
        <h2 className="hud fringe text-lg text-phosphor">STATS</h2>

        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ['PLAYED', stats.played],
            ['WIN %', winRate(stats)],
            ['STREAK', stats.currentStreak],
            ['BEST', stats.maxStreak],
          ].map(([label, value]) => (
            <div key={label as string} className="bg-bezel bevel px-3 py-3 text-center">
              <dt className="hud text-[10px] text-phosphor-dim">{label}</dt>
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
                  <span className="hud w-4 text-[10px] text-phosphor-dim">{i + 1}</span>
                  <div className="h-6 flex-1 bg-phosphor-ghost/20">
                    <div
                      className="flex h-full items-center justify-end bg-phosphor px-2"
                      // Always leave a sliver so a zero row is still a row.
                      style={{ width: `${Math.max((count / peak) * 100, count ? 12 : 4)}%` }}
                    >
                      {count > 0 && <span className="hud text-[10px] text-void">{count}</span>}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        </div>

        <button
          type="button"
          onClick={() => {
            if (confirm('Reset all stats? This cannot be undone.')) resetStats();
          }}
          className="hud self-start bg-bezel bevel px-3 py-2 text-[10px] text-phosphor-dim hover:text-magenta"
        >
          RESET STATS
        </button>
      </div>
    </Shell>
  );
}
