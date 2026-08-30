import { describe, expect, it } from 'vitest';
import { normalizeIsrc } from './isrc';

/**
 * Tier 1 is identity resolution and silently degrades to fuzzy matching when
 * the ISRC is misformatted, so this one-liner is load-bearing.
 */

describe('normalizeIsrc', () => {
  it('uppercases and strips separators', () => {
    // The endpoint expects USQX91300105; a hyphenated ISRC silently 404s.
    expect(normalizeIsrc('us-qx9-13-00105')).toBe('USQX91300105');
    expect(normalizeIsrc(' USQX9 1300105 ')).toBe('USQX91300105');
  });
});
