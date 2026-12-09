/**
 * Date helpers shared by the server's daily seeding and the client's
 * already-played guard.
 *
 * Deliberately free of node imports, exactly like `round-view.ts`, `isrc.ts`,
 * and `dedupe.ts`: `seed.ts` imports `node:crypto` at module scope, so anything
 * living there can never reach a client component. The daily guard has to agree
 * with the server on which day it is, and two copies of that rule would drift.
 * `seed.ts` re-exports `utcDateStamp` so its existing callers and tests are
 * unaffected.
 */

/** UTC so players in different timezones agree on the day (§7). */
export function utcDateStamp(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Milliseconds until the next UTC midnight — when the daily answer rolls over.
 *
 * Must be UTC, not local: the answer is seeded from {@link utcDateStamp}, so a
 * countdown to local midnight would tell most of the world the wrong time.
 */
export function msUntilNextUtcDay(now = new Date()): number {
  const next = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
  );
  return next - now.getTime();
}

/** "7H 12M" — coarse on purpose; a ticking seconds readout invites watching it. */
export function formatCountdown(ms: number): string {
  const totalMinutes = Math.max(0, Math.ceil(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}H ${minutes}M` : `${minutes}M`;
}
