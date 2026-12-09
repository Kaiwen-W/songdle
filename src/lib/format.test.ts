import { describe, expect, it } from 'vitest';
import { formatDuration, formatDurationShort, formatDurationSpoken } from './format';
import { LADDER_MS } from './config';

/**
 * The reveal bar announced "1 SECONDS" on stage three of every round. These
 * pin the singular, and check every real ladder value rather than only the
 * boundary that happened to be wrong.
 */

describe('formatDuration', () => {
  it('keeps sub-second stages in milliseconds', () => {
    expect(formatDuration(100)).toBe('100 MS');
    expect(formatDuration(300)).toBe('300 MS');
  });

  it('singularises exactly one second', () => {
    expect(formatDuration(1000)).toBe('1 SECOND');
  });

  it('pluralises everything else', () => {
    expect(formatDuration(2500)).toBe('2.5 SECONDS');
    expect(formatDuration(6000)).toBe('6 SECONDS');
    expect(formatDuration(15000)).toBe('15 SECONDS');
  });

  it('never renders a bare plural for the real ladder', () => {
    for (const ms of LADDER_MS) {
      expect(formatDuration(ms)).not.toBe('1 SECONDS');
    }
  });
});

describe('formatDurationShort', () => {
  it('trims trailing zeros', () => {
    expect(LADDER_MS.map(formatDurationShort)).toEqual([
      '0.1s',
      '0.3s',
      '1s',
      '2.5s',
      '6s',
      '15s',
    ]);
  });
});

describe('formatDurationSpoken', () => {
  it('never abbreviates, so a screen reader does not spell it out', () => {
    expect(formatDurationSpoken(100)).toBe('0.1 seconds');
    expect(formatDurationSpoken(15000)).toBe('15 seconds');
  });

  it('singularises exactly one second', () => {
    expect(formatDurationSpoken(1000)).toBe('1 second');
  });
});
