'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Shell, ErrorPanel } from '@/components/Shell';
import { GuessSlots } from '@/components/GuessSlots';
import { RevealBar } from '@/components/RevealBar';
import { PlayButton } from '@/components/PlayButton';
import { GuessRow } from '@/components/GuessRow';
import { RoundResult } from '@/components/RoundResult';
import { useGame } from '@/store/game';
import type { GameMode } from '@/lib/types';

const SET_LENGTH = 5;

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
    rehydratePool,
    startRound,
    resumeRound,
    guess,
    skip,
    clearError,
  } = useGame();

  const [audioError, setAudioError] = useState<string | null>(null);
  const booted = useRef(false);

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
      // A refresh mid-round resumes at the same stage (§6); a finished round, or
      // one from another mode or pool, is discarded so a new game starts fresh.
      const poolId = useGame.getState().pool?.poolId;
      const resumed = await resumeRound({ mode, poolId });
      if (!resumed) await startRound(mode);
    })();
  }, [mode, rehydratePool, resumeRound, router, startRound]);

  const setComplete = mode === 'set' && setIndex >= SET_LENGTH;

  if (!pool) {
    return (
      <Shell>
        <p className="hud text-xs text-phosphor-dim">LOADING…</p>
      </Shell>
    );
  }

  if (setComplete) {
    const solved = setScores.filter((s) => s > 0).length;
    return (
      <Shell>
        <section className="panel flex flex-col gap-4 p-5">
          <h2 className="hud fringe text-lg text-phosphor">SET COMPLETE</h2>
          <p className="text-sm text-phosphor-dim">
            {solved} of {SET_LENGTH} solved on “{pool.name}”.
          </p>
          <ol className="flex flex-col gap-1 text-sm">
            {setScores.map((s, i) => (
              <li key={i} className="flex justify-between border-b border-phosphor-ghost/40 py-1">
                <span className="text-phosphor-dim">Song {i + 1}</span>
                <span className={s > 0 ? 'text-phosphor' : 'text-magenta'}>
                  {s > 0 ? `${s}/6` : 'missed'}
                </span>
              </li>
            ))}
          </ol>
          <button
            type="button"
            onClick={() => router.push('/')}
            className="hud bg-phosphor px-4 py-3 text-xs text-void hover:bg-phosphor-dim"
          >
            NEW GAME
          </button>
        </section>
      </Shell>
    );
  }

  const over = round?.status !== 'in-progress' && round != null;

  return (
    <Shell>
      <div className="flex flex-col gap-5">
        <div className="flex items-baseline justify-between">
          <p className="truncate text-xs text-phosphor-dim">{pool.name}</p>
          <p className="hud text-[10px] text-phosphor-dim">
            {mode === 'set' ? `SONG ${Math.min(setIndex + 1, SET_LENGTH)}/${SET_LENGTH}` : mode.toUpperCase()}
          </p>
        </div>

        {error && <ErrorPanel title={error.title} detail={error.detail} onDismiss={clearError} />}
        {audioError && (
          <ErrorPanel
            title="AUDIO FAILED"
            detail={`The preview could not be played (${audioError}). Skip to the next song.`}
            onDismiss={() => setAudioError(null)}
          />
        )}

        {phase === 'loading' && !round && <p className="hud text-xs text-phosphor-dim">FINDING A SONG…</p>}

        {round && !over && (
          <>
            <div className="flex justify-center py-2">
              <PlayButton
                // Remounts on a new round, resetting its playback state.
                key={round.roundId}
                roundId={round.roundId}
                unlockedMs={round.unlockedMs}
                onError={setAudioError}
              />
            </div>
            <RevealBar stage={round.stage} />
            <GuessSlots round={round} />
            <GuessRow
              tracks={pool.tracks}
              onGuess={(t) => guess(t.key, `${t.title} — ${t.artist}`)}
              onSkip={skip}
            />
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

export default function PlayPage() {
  // useSearchParams needs a Suspense boundary.
  return (
    <Suspense fallback={null}>
      <PlayScreen />
    </Suspense>
  );
}
