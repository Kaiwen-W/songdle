'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { fragmentPlayer } from '@/lib/audio';
import { buildShareText } from '@/lib/share';
import { useCopyFeedback } from '@/lib/use-copy';
import { FULL_PREVIEW_MS } from '@/lib/config';
import { sourceName, trackUrl } from '@/lib/links';
import type { ClientRound } from '@/lib/client-types';
import type { GameMode } from '@/lib/types';

/**
 * End of round (§7): reveal album art, title, and artist, play the full 30s
 * preview, then offer the emoji share grid.
 */
export function RoundResult({
  round,
  poolName,
  mode,
  onNext,
  nextLabel = 'NEXT SONG',
}: {
  round: ClientRound;
  poolName: string;
  mode: GameMode;
  onNext: () => void;
  nextLabel?: string;
}) {
  // Starts true because the reveal auto-plays on mount; the effect below only
  // ever clears it. Initialising to false would mean a synchronous setState in
  // that effect, which cascades a render.
  const [playingFull, setPlayingFull] = useState(true);
  const [progress, setProgress] = useState(0);
  const won = round.status === 'won';
  const track = round.track;
  const autoPlayed = useRef(false);
  const raf = useRef<number | null>(null);

  const shareText = buildShareText({
    poolName,
    mode,
    guesses: round.guesses,
    won,
  });

  // No readiness branch: if the buffer was never decoded, play() rejects and
  // the `finally` clears the flag. Keeping it in the promise chain avoids a
  // synchronous setState in the effect body.
  const playFull = useCallback(() => {
    setPlayingFull(true);

    const player = fragmentPlayer();
    // `durationMs` is the decoded length, so the bar tracks the audio that is
    // actually there rather than the nominal 30s — a short preview would
    // otherwise leave the bar stranded part-way.
    const total = player.durationMs || round.fullMs || FULL_PREVIEW_MS;
    const startedAt = performance.now();
    const tick = () => {
      const elapsed = performance.now() - startedAt;
      setProgress(Math.min(elapsed / total, 1));
      if (elapsed < total) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);

    return player
      .play(0, round.fullMs ?? FULL_PREVIEW_MS)
      .catch(() => undefined)
      .finally(() => {
        if (raf.current) cancelAnimationFrame(raf.current);
        setProgress(0);
        setPlayingFull(false);
      });
  }, [round.fullMs]);

  // Play the full preview once on reveal. The AudioContext is already unlocked
  // by this point — the player pressed play to hear the fragment.
  useEffect(() => {
    if (autoPlayed.current) return;
    autoPlayed.current = true;
    playFull();
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
      fragmentPlayer().stop();
    };
  }, [playFull]);

  const { copied, copy } = useCopyFeedback(shareText);

  return (
    <section className="flex w-full flex-col items-center gap-5 panel p-5" aria-live="polite">
      <h2 className={`hud fringe text-lg ${won ? 'text-phosphor' : 'text-magenta'}`}>
        {won ? 'CORRECT' : 'ROUND OVER'}
      </h2>

      {track && (
        <div className="flex w-full items-center gap-4">
          {track.art && (
            // eslint-disable-next-line @next/next/no-img-element -- remote CDN art, no loader configured
            <img
              src={track.art}
              alt=""
              width={96}
              height={96}
              className="h-24 w-24 shrink-0 border-3 border-phosphor-ghost object-cover"
              style={{ borderWidth: 'var(--bevel)' }}
            />
          )}
          <div className="min-w-0">
            {/* Real casing, not HUD uppercase — titles must read at a glance. */}
            <p className="truncate text-base text-phosphor">{track.title}</p>
            <p className="truncate text-sm text-phosphor-dim">{track.artist}</p>
            {track.album && <p className="truncate text-xs text-phosphor-dim/80">{track.album}</p>}
            <a
              href={trackUrl(track.source, track.id)}
              target="_blank"
              rel="noopener noreferrer"
              className="hud mt-2 inline-flex min-h-11 items-center text-[11px] text-phosphor-dim
                         underline hover:text-phosphor"
            >
              OPEN IN {sourceName(track.source)} ↗
            </a>
          </div>
        </div>
      )}

      <div className="w-full">
        <button
          type="button"
          onClick={() => {
            if (playingFull) {
              fragmentPlayer().stop();
              setPlayingFull(false);
              return;
            }
            playFull();
          }}
          className="hud w-full bg-bezel bevel px-4 py-2 text-xs text-phosphor-dim hover:text-phosphor"
        >
          {playingFull ? 'STOP' : 'PLAY FULL PREVIEW'}
        </button>
        {/* The reveal auto-plays ~30s with no sense of how long STOP is for. */}
        <div className="mt-1 h-1 w-full bg-phosphor-ghost/25" aria-hidden>
          <div className="h-full bg-phosphor" style={{ width: `${progress * 100}%` }} />
        </div>
      </div>

      <pre className="w-full overflow-x-auto whitespace-pre-wrap wrap-break-word bg-void p-3 text-center text-sm text-phosphor">
        {shareText}
      </pre>

      <div className="flex w-full flex-col gap-2 sm:flex-row">
        <button
          type="button"
          onClick={copy}
          className="hud flex-1 bg-bezel bevel px-4 py-3 text-xs text-phosphor hover:bg-phosphor-ghost/20"
        >
          {copied ? 'COPIED' : 'COPY SCORE'}
        </button>
        <button
          type="button"
          onClick={onNext}
          className="hud flex-1 bg-phosphor px-4 py-3 text-xs text-void hover:bg-phosphor-dim"
        >
          {nextLabel}
        </button>
      </div>
    </section>
  );
}
