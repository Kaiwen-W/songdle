import { describe, expect, it } from 'vitest';
import { buildSetShareText, buildShareText } from './share';
import { MAX_GUESSES, SET_LENGTH } from './config';

/** The share grid is the game's only outward-facing artefact (§7). */

const guesses = (...outcomes: ('wrong' | 'skip' | 'correct')[]) =>
  outcomes.map((outcome) => ({ outcome }));

describe('buildShareText', () => {
  it('pads the grid to the full ladder length', () => {
    const [, grid] = buildShareText({
      poolName: 'Rock Essentials',
      mode: 'daily',
      guesses: guesses('wrong', 'correct'),
      won: true,
    }).split('\n');
    expect([...grid]).toHaveLength(MAX_GUESSES);
    expect(grid).toBe('🟥🟩⬛⬛⬛⬛');
  });

  it('scores a win by slots used', () => {
    const text = buildShareText({
      poolName: 'P',
      mode: 'endless',
      guesses: guesses('skip', 'wrong', 'correct'),
      won: true,
    });
    expect(text).toContain(`3/${MAX_GUESSES}`);
    expect(text).toContain('⬜🟥🟩');
  });

  it('scores a loss as X', () => {
    const text = buildShareText({
      poolName: 'P',
      mode: 'set',
      guesses: guesses('wrong', 'wrong', 'wrong', 'wrong', 'wrong', 'wrong'),
      won: false,
    });
    expect(text).toContain(`X/${MAX_GUESSES}`);
    expect(text).toContain('🟥🟥🟥🟥🟥🟥');
  });

  it('labels each mode', () => {
    const of = (mode: 'endless' | 'set' | 'daily') =>
      buildShareText({ poolName: 'P', mode, guesses: [], won: false });
    expect(of('daily')).toContain('daily');
    expect(of('set')).toContain('set of 5');
    expect(of('endless')).toContain('playlist');
  });

  it('names the pool', () => {
    expect(
      buildShareText({ poolName: 'All Out 80s', mode: 'daily', guesses: [], won: false }),
    ).toContain('"All Out 80s"');
  });
});

describe('buildSetShareText', () => {
  const grids: ('wrong' | 'skip' | 'correct')[][] = [
    ['correct'],
    ['wrong', 'wrong', 'correct'],
    ['wrong', 'wrong', 'wrong', 'wrong', 'wrong', 'wrong'],
    ['skip', 'correct'],
    ['wrong', 'correct'],
  ];

  it('renders one padded row per song', () => {
    const lines = buildSetShareText({ poolName: 'P', grids }).split('\n');
    expect(lines).toHaveLength(SET_LENGTH + 1);
    for (const row of lines.slice(1)) expect([...row]).toHaveLength(MAX_GUESSES);
    expect(lines[1]).toBe('🟩⬛⬛⬛⬛⬛');
    expect(lines[3]).toBe('🟥🟥🟥🟥🟥🟥');
  });

  it('counts solved songs, not slots used', () => {
    expect(buildSetShareText({ poolName: 'P', grids })).toContain(`4/${SET_LENGTH}`);
  });

  it('names the pool', () => {
    expect(buildSetShareText({ poolName: 'All Out 80s', grids })).toContain('"All Out 80s"');
  });
});
