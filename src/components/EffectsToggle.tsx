'use client';

import { useEffect, useSyncExternalStore } from 'react';
import {
  getReduceEffects,
  getReduceEffectsServer,
  setReduceEffects,
  subscribeReduceEffects,
} from '@/lib/prefs';

/**
 * "Reduce effects" toggle, independent of the OS setting (§9).
 *
 * `prefers-reduced-motion` already kills flicker, scanlines, and phosphor decay
 * via CSS; this exists for players who want the effects gone without changing a
 * system preference.
 */
export function EffectsToggle() {
  const reduced = useSyncExternalStore(
    subscribeReduceEffects,
    getReduceEffects,
    getReduceEffectsServer,
  );

  // Syncing a class onto <html> is exactly what an effect is for: pushing React
  // state out to an external system.
  useEffect(() => {
    document.documentElement.classList.toggle('reduce-effects', reduced);
  }, [reduced]);

  return (
    // No `aria-pressed`: the label already reports the current state, and
    // changing both meant a screen reader announced "EFFECTS ON, not pressed".
    // The explicit label names the action the press performs.
    <button
      type="button"
      onClick={() => setReduceEffects(!reduced)}
      aria-label={reduced ? 'Turn visual effects on' : 'Turn visual effects off'}
      className="hud flex min-h-11 items-center px-2 text-[11px] text-phosphor-dim
                 hover:text-phosphor"
    >
      {reduced ? 'EFFECTS OFF' : 'EFFECTS ON'}
    </button>
  );
}
