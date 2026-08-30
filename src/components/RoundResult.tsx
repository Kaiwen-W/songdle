'use client';

import { useEffect, useRef, useState } from 'react';
import { fragmentPlayer } from '@/lib/audio';
import { buildShareText, copyToClipboard } from '@/lib/share';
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
  const [copied, setCopied] = useState(false);
  // Starts true because the reveal auto-plays on mount; the effect below only
  // ever clears it. Initialising to false would mean a synchronous setState in
  // that effect, which cascades a render.
  const [playingFull, setPlayingFull] = useState(true);
  const won = round.status === 'won';
  const track = round.track;
  const autoPlayed = useRef(false);

  const shareText = buildShareText({
    poolName,
    mode,
    guesses: round.guesses,
    won,
  });

  // Play the full preview once on reveal. The AudioContext is already unlocked
  // by this point — the player pressed play to hear the fragment.
  useEffect(() => {
    if (autoPlayed.current) return;
    autoPlayed.current = true;
    const player = fragmentPlayer();
    // No readiness branch here: if the buffer was never decoded, play() rejects
    // and the `finally` clears the flag. Keeping it in the promise chain avoids
    // a synchronous setState in the effect body.
    player
      .play(0, round.fullMs ?? 30_000)
      .catch(() => undefined)
      .finally(() => setPlayingFull(false));
    return () => player.stop();
  }, [round.fullMs]);

  async function share() {
    setCopied(await copyToClipboard(shareText));
    setTimeout(() => setCopied(false), 2000);
  }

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
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => {
          const player = fragmentPlayer();
          if (playingFull) {
            player.stop();
            setPlayingFull(false);
            return;
          }
          setPlayingFull(true);
          player
            .play(0, round.fullMs ?? 30_000)
            .catch(() => undefined)
            .finally(() => setPlayingFull(false));
        }}
        className="hud w-full bg-bezel bevel px-4 py-2 text-xs text-phosphor-dim hover:text-phosphor"
      >
        {playingFull ? 'STOP' : 'PLAY FULL PREVIEW'}
      </button>

      <pre className="w-full overflow-x-auto whitespace-pre-wrap wrap-break-word bg-void p-3 text-center text-sm text-phosphor">
        {shareText}
      </pre>

      <div className="flex w-full flex-col gap-2 sm:flex-row">
        <button
          type="button"
          onClick={share}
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
