'use client';

import { useEffect, useRef, useState } from 'react';
import { LADDER_MS } from '@/lib/config';
import { formatDuration } from '@/lib/format';

/**
 * The segmented reveal bar as a phosphor burn-in meter (§9's signature element).
 *
 * Segment widths are proportional to each stage's share of the ladder, so the
 * bar is a picture of the ladder rather than six equal boxes. As a segment
 * unlocks it flares to full white and decays back to amber over ~400ms, the way
 * phosphor persistence actually looked. Previously-lit segments keep a faint
 * ghost — that is the burn-in.
 *
 * This is the one element that should be elaborate; everything else stays quiet.
 */

/** Per-stage share of the ladder, so segment widths reflect real durations. */
const SEGMENT_SHARE = LADDER_MS.map((ms, i) => ms - (i === 0 ? 0 : LADDER_MS[i - 1]));
const TOTAL = SEGMENT_SHARE.reduce((a, b) => a + b, 0);

/**
 * Widths in percent, proportional to each stage's share of the ladder.
 *
 * The raw proportions are extreme — the 100ms segment is 0.7% of the total and
 * the last is 60% — so each gets a floor and the set is renormalised to 100%.
 * The result still reads as "increasing width" without the first three
 * collapsing to invisible slivers.
 *
 * These must be fixed widths, not flex-grow: letting the segments grow equalises
 * them and destroys the proportionality that makes the bar a picture of the
 * ladder rather than six boxes.
 */
const MIN_SHARE = 0.05;
/** Must match the `gap-0.5` on the segment row below. */
const GAP_PX = 2;
const SEGMENT_WIDTHS = (() => {
  const floored = SEGMENT_SHARE.map((s) => Math.max(s / TOTAL, MIN_SHARE));
  const sum = floored.reduce((a, b) => a + b, 0);
  return floored.map((f) => (f / sum) * 100);
})();

export function RevealBar({ stage }: { stage: number }) {
  const [flaring, setFlaring] = useState<number | null>(null);
  const previous = useRef(stage);

  useEffect(() => {
    if (stage > previous.current) {
      setFlaring(stage);
      const t = setTimeout(() => setFlaring(null), 400);
      previous.current = stage;
      return () => clearTimeout(t);
    }
    previous.current = stage;
  }, [stage]);

  const unlockedMs = LADDER_MS[Math.min(stage, LADDER_MS.length - 1)];

  return (
    <div className="w-full">
      {/*
        Single row, never wrapping — the proportional widths are the point, and
        wrapping would break the reading of the bar as a picture of the ladder.
        The widths are renormalised to exactly 100%, so the inter-segment gaps
        have to be subtracted from each segment rather than added to the row;
        otherwise the six of them plus five 2px gaps overflow the container.
      */}
      <div className="flex w-full gap-0.5">
        {SEGMENT_WIDTHS.map((width, i) => {
          const lit = i <= stage;
          const isCurrent = i === stage;
          return (
            <div
              key={i}
              style={{ width: `calc(${width}% - ${(GAP_PX * (SEGMENT_WIDTHS.length - 1)) / SEGMENT_WIDTHS.length}px)` }}
              className={[
                'h-3 shrink-0 transition-colors duration-300',
                lit ? 'bg-phosphor' : 'bg-phosphor-ghost/25',
                // Burn-in: segments lit earlier keep a faint ghost.
                lit && !isCurrent ? 'opacity-60' : '',
                flaring === i ? 'flare' : '',
              ].join(' ')}
            />
          );
        })}
      </div>

      {/*
        The live region spans both halves. It used to wrap the duration alone,
        so a screen reader announced a bare "300 MS" with no indication of what
        had changed.
      */}
      <div className="mt-2 flex items-baseline justify-between" aria-live="polite">
        <span className="hud text-phosphor text-xs sm:text-sm">{formatDuration(unlockedMs)}</span>
        <span className="hud text-phosphor-dim text-[11px] sm:text-xs">UNLOCKED</span>
      </div>
    </div>
  );
}
