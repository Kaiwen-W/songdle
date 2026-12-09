'use client';

import { useEffect, useRef, useState } from 'react';
import { fragmentPlayer } from '@/lib/audio';
import { formatDurationSpoken } from '@/lib/format';

/**
 * The primary action (§10.3): large, circular, centred, high contrast.
 *
 * Also the gesture that unlocks the AudioContext — browsers will not start
 * audio outside a user gesture handler, so the first press does double duty
 * (§4).
 */
export function PlayButton({
  roundId,
  unlockedMs,
  onError,
}: {
  roundId: string;
  unlockedMs: number;
  onError?: (message: string) => void;
}) {
  const [state, setState] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [progress, setProgress] = useState(0);
  /**
   * Press confirmation, held for a fixed minimum. `state === 'playing'` is not
   * enough on its own: at stage 0 it lasts 100ms, so the button gave no evidence
   * it had done anything at exactly the stage where the audio is too short to
   * serve as its own feedback.
   */
  const [flash, setFlash] = useState(false);
  const raf = useRef<number | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // NOTE: this component is mounted with key={roundId} by its parent, so a new
  // round remounts it and resets state. That is React's prescribed way to reset
  // on a prop change — an effect that setStates on [roundId] cascades a render.

  useEffect(() => () => {
    if (raf.current) cancelAnimationFrame(raf.current);
    if (flashTimer.current) clearTimeout(flashTimer.current);
  }, []);

  async function press() {
    if (state === 'playing') return;
    const player = fragmentPlayer();

    setFlash(true);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(false), 320);

    try {
      // Always load: `load()` no-ops when this round is already decoded, and
      // keying the call on "any buffer exists" was the weaker check — it says
      // nothing about WHICH round the buffer belongs to, so it depended on
      // startRound having reset the singleton. This asks the right question.
      if (!player.hasRound(roundId)) setState('loading');
      await player.load(roundId);

      setState('playing');
      const startedAt = performance.now();
      const tick = () => {
        const elapsed = performance.now() - startedAt;
        setProgress(Math.min(elapsed / unlockedMs, 1));
        if (elapsed < unlockedMs) raf.current = requestAnimationFrame(tick);
      };
      raf.current = requestAnimationFrame(tick);

      // Preview mode always starts at the top of the clip. Note the clip itself
      // often begins partway into the song (§4) — this is the start of the
      // fragment, not of the song.
      await player.play(0, unlockedMs);
    } catch (e) {
      onError?.(e instanceof Error ? e.message : 'audio failed');
    } finally {
      if (raf.current) cancelAnimationFrame(raf.current);
      setProgress(0);
      setState('idle');
    }
  }

  const label = state === 'loading' ? 'LOADING' : state === 'playing' ? 'PLAYING' : 'PRESS TO LISTEN';

  return (
    <div className="flex flex-col items-center gap-3">
      <button
        // Target for the play screen's space-to-replay shortcut.
        id="play-fragment"
        type="button"
        onClick={press}
        disabled={state === 'loading'}
        aria-label={`Play ${formatDurationSpoken(unlockedMs)} of the song`}
        className={[
          `relative grid h-28 w-28 place-items-center rounded-full bg-bezel bevel
           text-phosphor transition-colors hover:bg-phosphor-ghost/20
           disabled:cursor-wait sm:h-32 sm:w-32`,
          flash || state === 'playing'
            ? 'ring-2 ring-phosphor ring-offset-2 ring-offset-void'
            : '',
        ].join(' ')}
        style={{ borderRadius: '9999px' }}
      >
        {/* Progress sweep: a conic wipe over the unlocked duration. */}
        <span
          aria-hidden
          className="pointer-events-none absolute inset-1.5 rounded-full"
          style={{
            background:
              progress > 0
                ? `conic-gradient(var(--phosphor) ${progress * 360}deg, transparent 0deg)`
                : 'transparent',
            opacity: 0.25,
          }}
        />
        <span aria-hidden className="text-4xl leading-none">
          {state === 'playing' ? '❚❚' : '▶'}
        </span>
      </button>

      <span className="hud text-xs text-phosphor-dim">{label}</span>
    </div>
  );
}
