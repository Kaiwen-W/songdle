'use client';

import { Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Shell, ErrorPanel } from '@/components/Shell';
import { GuessSlots } from '@/components/GuessSlots';
import { RevealBar } from '@/components/RevealBar';
import { PlayButton } from '@/components/PlayButton';
import { GuessRow } from '@/components/GuessRow';
import { AlbumLookup } from '@/components/AlbumLookup';
import { RoundResult } from '@/components/RoundResult';
import { DailyRecall } from '@/components/DailyRecall';
import { SetSummary } from '@/components/SetSummary';
import { useGame } from '@/store/game';
import { SET_LENGTH } from '@/lib/config';
import { dailyKey, loadDaily, loadDailyServer, subscribeDaily } from '@/lib/daily';
import type { GameMode } from '@/lib/types';

function PlayScreen() {
  const router = useRouter();
  const params = useSearchParams();
  const mode = (params.get('mode') as GameMode) || 'endless';

  const {
    pool,
    round,
    phase,
    error,
    setIndex,
    setScores,
    setGrids,
    guessedKeys,
    startSet,
    rehydratePool,
    startRound,
    resumeRound,
    guess,
    skip,
    clearError,
  } = useGame();

  /**
   * Tagged with the round it belongs to rather than cleared on round change.
   * An effect calling setAudioError(null) would be a setState in an effect body
   * — the cascading-render pattern this codebase avoids — and leaving it untagged
   * meant the panel and its TRY ANOTHER SONG button followed the player into the
   * next song, which plays fine.
   */
  const [audioError, setAudioError] = useState<{ roundId: string; message: string } | null>(null);
  const booted = useRef(false);

  const daily = useSyncExternalStore(subscribeDaily, loadDaily, loadDailyServer);
  const dailyRecord = pool && mode === 'daily' ? daily[dailyKey(pool.poolId)] : undefined;

  // Boot: rebuild the pool if this is a fresh navigation, then resume an
  // in-flight round or start a new one. Runs once.
  useEffect(() => {
    if (booted.current) return;
    booted.current = true;

    (async () => {
      const ready = await rehydratePool();
      if (!ready) {
        router.replace('/');
        return;
      }

      const poolId = useGame.getState().pool?.poolId;

      // Today's daily is already finished: show it rather than minting a second
      // round against the same answer.
      if (mode === 'daily' && poolId && loadDaily()[dailyKey(poolId)]) return;

      // A refresh mid-round resumes at the same stage (§6); a finished round, or
      // one from another mode or pool, is discarded so a new game starts fresh.
      const resumed = await resumeRound({ mode, poolId });
      if (resumed) return;

      // Belt-and-braces for a direct navigation to /play?mode=set carrying a
      // completed set in memory. The landing page clears this on the way in;
      // without the second check the screen renders the old results forever.
      if (mode === 'set' && useGame.getState().setIndex >= SET_LENGTH) startSet();

      await startRound(mode);
    })();
  }, [mode, rehydratePool, resumeRound, router, startRound, startSet]);

  // Space replays the unlocked fragment. Players replay constantly and were
  // having to click the button every time; guarded so it never steals a space
  // from the guess box.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.code !== 'Space' && e.key !== ' ') return;
      const el = document.activeElement;
      const typing =
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        (el instanceof HTMLElement && el.isContentEditable);
      if (typing || el instanceof HTMLButtonElement || el instanceof HTMLAnchorElement) return;
      const btn = document.getElementById('play-fragment');
      if (!btn) return;
      e.preventDefault();
      (btn as HTMLButtonElement).click();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const setComplete = mode === 'set' && setIndex >= SET_LENGTH;

  if (!pool) {
    return (
      <Shell>
        <Skeleton label="LOADING…" />
      </Shell>
    );
  }

  if (dailyRecord) {
    return (
      <Shell>
        <DailyRecall record={dailyRecord} onNewGame={() => router.push('/')} />
      </Shell>
    );
  }

  if (setComplete) {
    return (
      <Shell>
        <SetSummary
          poolName={pool.name}
          scores={setScores}
          grids={setGrids}
          onNewGame={() => {
            startSet();
            router.push('/');
          }}
        />
      </Shell>
    );
  }

  const over = round?.status !== 'in-progress' && round != null;
  // Only surface a failure that belongs to the round on screen.
  const staleFreeAudioError =
    audioError && audioError.roundId === round?.roundId ? audioError.message : null;

  return (
    <Shell>
      <div className="flex flex-col gap-5">
        <div className="flex items-baseline justify-between">
          <p className="truncate text-xs text-phosphor-dim">{pool.name}</p>
          <p className="hud text-[11px] text-phosphor-dim">
            {/* Position AND score: the header said which song you were on but
                not how many you had solved, which is what the mode is about. */}
            {mode === 'set'
              ? `SONG ${Math.min(setIndex + 1, SET_LENGTH)}/${SET_LENGTH} · ${setScores.filter((s) => s > 0).length} SOLVED`
              : mode.toUpperCase()}
          </p>
        </div>

        {error && <ErrorPanel title={error.title} detail={error.detail} onDismiss={clearError} />}
        {staleFreeAudioError && (
          <ErrorPanel
            title="AUDIO FAILED"
            detail={`The preview could not be played (${staleFreeAudioError}). This one is on us, not you — start a fresh song and it will not cost a guess.`}
            onDismiss={() => setAudioError(null)}
          />
        )}
        {staleFreeAudioError && mode !== 'daily' && (
          <button
            type="button"
            onClick={() => {
              setAudioError(null);
              startRound(mode);
            }}
            className="hud min-h-11 bg-bezel bevel px-4 py-3 text-xs text-phosphor
                       hover:bg-phosphor-ghost/20"
          >
            TRY ANOTHER SONG
          </button>
        )}

        {/* A skeleton, not a line of text: the button, bar, and six slots
            appearing at once shifted the whole screen on every round. */}
        {phase === 'loading' && !round && <Skeleton label="FINDING A SONG…" />}

        {round && !over && (
          <>
            <div className="flex justify-center py-2">
              <PlayButton
                // Remounts on a new round, resetting its playback state.
                key={round.roundId}
                roundId={round.roundId}
                unlockedMs={round.unlockedMs}
                onError={(message) => setAudioError({ roundId: round.roundId, message })}
              />
            </div>
            <RevealBar stage={round.stage} />
            <GuessSlots round={round} />
            <AlbumLookup
              // Remounts on a new round, so a lookup never carries over.
              key={`album-${round.roundId}`}
              tracks={pool.tracks}
              guessedKeys={guessedKeys}
              onGuess={(t) => guess(t.key, `${t.title} — ${t.artist}`)}
            />
            {/* Sticky on small screens so the primary input stays reachable
                without scrolling. The suggestion list already opens upward. */}
            <div className="sticky bottom-0 -mx-4 bg-void px-4 py-3 sm:static sm:mx-0 sm:bg-transparent sm:p-0">
              <GuessRow
                key={round.roundId}
                tracks={pool.tracks}
                guessedKeys={guessedKeys}
                onGuess={(t) => guess(t.key, `${t.title} — ${t.artist}`)}
                onSkip={skip}
              />
            </div>
          </>
        )}

        {round && over && (
          <>
            <RevealBar stage={round.stage} />
            <GuessSlots round={round} />
            <RoundResult
              round={round}
              poolName={pool.name}
              mode={mode}
              nextLabel={mode === 'daily' ? 'BACK' : 'NEXT SONG'}
              onNext={() => {
                if (mode === 'daily') router.push('/');
                else startRound(mode);
              }}
            />
          </>
        )}
      </div>
    </Shell>
  );
}

/**
 * Placeholder in the shape of the real screen.
 *
 * The loading state used to be one dim line, so the play button, reveal bar,
 * and six guess slots all popped in together — a full-height layout shift at
 * the start of every round.
 */
function Skeleton({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-5" aria-busy="true">
      <p className="hud text-xs text-phosphor-dim">{label}</p>
      <div className="flex justify-center py-2">
        <div className="h-28 w-28 rounded-full bg-bezel bevel sm:h-32 sm:w-32" />
      </div>
      <RevealBar stage={0} />
      <GuessSlots round={null} />
    </div>
  );
}

export default function PlayPage() {
  // useSearchParams needs a Suspense boundary.
  return (
    <Suspense fallback={null}>
      <PlayScreen />
    </Suspense>
  );
}
