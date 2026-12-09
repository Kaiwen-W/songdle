/**
 * Duration copy for the reveal ladder.
 *
 * One definition, three renderings. The reveal bar, the how-to-play ladder, and
 * the play button's `aria-label` all describe the same stage durations, and they
 * were each formatting them by hand — which is how the bar came to announce
 * "1 SECONDS" on stage three of every round.
 */

/** Seconds, trimmed: 2500 -> "2.5", 6000 -> "6". */
function seconds(ms: number): string {
  return (ms / 1000).toFixed(ms % 1000 === 0 ? 0 : 1);
}

/** HUD readout: "100 MS", "1 SECOND", "2.5 SECONDS". */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} MS`;
  const value = seconds(ms);
  return `${value} ${value === '1' ? 'SECOND' : 'SECONDS'}`;
}

/** Compact ladder form: "0.1s", "1s", "2.5s", "15s". */
export function formatDurationShort(ms: number): string {
  return `${Number((ms / 1000).toFixed(1))}s`;
}

/**
 * Spoken form for screen readers: "0.1 seconds", "1 second".
 *
 * Never "MS" — the play button used to announce "Play 15000 milliseconds of the
 * song", and an abbreviation there is read out letter by letter.
 */
export function formatDurationSpoken(ms: number): string {
  const value = Number((ms / 1000).toFixed(1));
  return `${value} ${value === 1 ? 'second' : 'seconds'}`;
}
