import { describe, expect, it } from 'vitest';
import { formatCountdown, msUntilNextUtcDay, utcDateStamp } from './date';
import { utcDateStamp as reexported } from './seed';

/**
 * The daily guard lives in the browser and the daily answer is seeded on the
 * server, so both have to agree on which day it is. UTC is the contract.
 */

describe('utcDateStamp', () => {
  it('is still reachable from seed.ts', () => {
    expect(reexported).toBe(utcDateStamp);
  });
});

describe('msUntilNextUtcDay', () => {
  it('counts to UTC midnight, not local midnight', () => {
    const at = new Date('2026-08-30T23:00:00Z');
    expect(msUntilNextUtcDay(at)).toBe(60 * 60 * 1000);
  });

  it('is a full day immediately after rollover', () => {
    expect(msUntilNextUtcDay(new Date('2026-08-30T00:00:00Z'))).toBe(86_400_000);
  });

  it('lands on the next stamp', () => {
    const at = new Date('2026-08-30T23:30:00Z');
    const next = new Date(at.getTime() + msUntilNextUtcDay(at));
    expect(utcDateStamp(at)).toBe('2026-08-30');
    expect(utcDateStamp(next)).toBe('2026-08-31');
  });

  it('crosses a month boundary', () => {
    const at = new Date('2026-08-31T22:00:00Z');
    const next = new Date(at.getTime() + msUntilNextUtcDay(at));
    expect(utcDateStamp(next)).toBe('2026-09-01');
  });
});

describe('formatCountdown', () => {
  it('drops the hours component under an hour', () => {
    expect(formatCountdown(45 * 60_000)).toBe('45M');
  });

  it('renders hours and minutes', () => {
    expect(formatCountdown((7 * 60 + 12) * 60_000)).toBe('7H 12M');
  });

  it('never goes negative on a stale clock', () => {
    expect(formatCountdown(-5000)).toBe('0M');
  });
});
