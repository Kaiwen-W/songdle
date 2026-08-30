import { describe, expect, it } from 'vitest';
import {
  matches,
  normalizeTitle,
  normalizeArtist,
  artistSimilarity,
  isBlocked,
  ARTIST_THRESHOLD,
} from './match';

/**
 * The fuzzy matcher guards tiers 2 and 3 (§4). It fails silently and ruins the
 * game when it is wrong — a karaoke recording slipping through is invisible
 * until a player hears it — so it earns real tests even as a minority path.
 */

const track = (title: string, artist: string, durationMs = 200_000) => ({ title, artist, durationMs });

describe('normalizeTitle', () => {
  it.each([
    ['Bohemian Rhapsody - Remastered 2011', 'bohemian rhapsody'],
    ['Wish You Were Here (Live at Wembley)', 'wish you were here'],
    ['Blinding Lights - Radio Edit', 'blinding lights'],
    ['Thriller (Deluxe Edition)', 'thriller'],
    ['Instant Crush (feat. Julian Casablancas)', 'instant crush'],
    ['Shape of You feat. Stormzy', 'shape of you'],
    ['Give Life Back to Music (Drumless Edition)', 'give life back to music'],
    ['One More Time - 2021 Remaster', 'one more time'],
  ])('strips release qualifiers: %s', (input, expected) => {
    expect(normalizeTitle(input)).toBe(expected);
  });

  it('keeps parentheses that are part of the actual title', () => {
    // "(I Can't Get No)" is the song, not a packaging note.
    expect(normalizeTitle("(I Can't Get No) Satisfaction")).toContain('i can t get no');
  });

  it('does NOT strip qualifiers that denote a different recording', () => {
    // A remix is a different recording; collapsing it would let the matcher
    // accept the wrong audio.
    expect(normalizeTitle('Dracula (JENNIE Remix)')).not.toBe('dracula');
    expect(normalizeTitle('Layla (Acoustic)')).not.toBe('layla');
  });

  it('folds diacritics and punctuation', () => {
    expect(normalizeTitle('Déjà Vu')).toBe('deja vu');
    expect(normalizeTitle('Don’t Stop Me Now!')).toBe('don t stop me now');
  });

  it('handles non-Latin titles without collapsing them to nothing', () => {
    // Nothing to fold, but it must not return an empty string and match everything.
    expect(normalizeTitle('夜に駆ける')).not.toBe('');
    expect(normalizeTitle('Пачка сигарет')).not.toBe('');
  });
});

describe('normalizeArtist / artistSimilarity', () => {
  it('treats & and "and" as the same', () => {
    expect(normalizeArtist('Simon & Garfunkel')).toBe(normalizeArtist('Simon and Garfunkel'));
  });

  it('scores a collaborator superset as an exact match', () => {
    // Spotify says "Daft Punk"; Deezer says "Daft Punk & Julian Casablancas".
    expect(artistSimilarity('Daft Punk', 'Daft Punk & Julian Casablancas')).toBe(1);
  });

  it('handles punctuation-heavy artist names', () => {
    expect(artistSimilarity('AC/DC', 'AC DC')).toBe(1);
    expect(artistSimilarity('Panic! At The Disco', 'Panic At The Disco')).toBe(1);
    // "P!nk" is genuinely one edit from "Pink" once the "!" becomes a space,
    // so it lands exactly on the threshold rather than above it. It still
    // clears the gate, which is all that matters — and in practice this artist
    // resolves at tier 1 by ISRC and never reaches the fuzzy path.
    expect(artistSimilarity('P!nk', 'Pink')).toBeGreaterThanOrEqual(ARTIST_THRESHOLD);
  });

  it('separates genuinely different artists', () => {
    expect(artistSimilarity('Oasis', 'Blur')).toBeLessThan(0.5);
  });
});

describe('isBlocked', () => {
  it.each([
    'Bohemian Rhapsody (Karaoke Version)',
    'Made Famous By Queen',
    'In The Style Of Adele',
    'Originally Performed By The Beatles',
    'A Tribute To Nirvana',
    'Cover Version',
  ])('rejects %s', (text) => {
    expect(isBlocked(text)).toBe(true);
  });

  it('leaves ordinary titles alone', () => {
    expect(isBlocked('Karma Police', 'Radiohead')).toBe(false);
  });
});

describe('matches', () => {
  it('accepts the same recording across a remaster label', () => {
    const v = matches(
      track('Bohemian Rhapsody', 'Queen', 354_000),
      track('Bohemian Rhapsody - Remastered 2011', 'Queen', 355_000),
    );
    expect(v.ok).toBe(true);
  });

  it('accepts a feat. difference', () => {
    const v = matches(
      track('Instant Crush', 'Daft Punk', 337_000),
      track('Instant Crush (feat. Julian Casablancas)', 'Daft Punk & Julian Casablancas', 337_000),
    );
    expect(v.ok).toBe(true);
  });

  it('rejects karaoke even when the title matches perfectly', () => {
    // The whole point of scoring artist independently: a perfect title must not
    // carry a karaoke artist through.
    const v = matches(
      track('Bohemian Rhapsody', 'Queen', 354_000),
      { ...track('Bohemian Rhapsody', 'Karaoke Kings', 354_000), album: 'Karaoke Hits Vol 3' },
    );
    expect(v.ok).toBe(false);
    expect(v.reason).toBe('blocked');
  });

  it('rejects a karaoke recording whose blocklist word only survives in raw text', () => {
    // "(Karaoke Version)" is stripped by normalisation, so the blocklist has to
    // run on the raw string or this slips through with a perfect title score.
    const v = matches(
      track('Someone Like You', 'Adele', 285_000),
      track('Someone Like You (Karaoke Version)', 'Ameritz Karaoke', 285_000),
    );
    expect(v.ok).toBe(false);
    expect(v.reason).toBe('blocked');
  });

  it('rejects a same-title song by a different artist', () => {
    const v = matches(track('Crazy', 'Gnarls Barkley', 178_000), track('Crazy', 'Aerosmith', 191_000));
    expect(v.ok).toBe(false);
    expect(v.reason).toBe('artist');
  });

  it('rejects on a large duration mismatch', () => {
    // Same names, but an edit less than half the length is not the same cut.
    const v = matches(track('Hey Jude', 'The Beatles', 425_000), track('Hey Jude', 'The Beatles', 180_000));
    expect(v.ok).toBe(false);
    expect(v.reason).toBe('duration');
  });

  it('tolerates a small duration difference', () => {
    const v = matches(track('Hey Jude', 'The Beatles', 425_000), track('Hey Jude', 'The Beatles', 440_000));
    expect(v.ok).toBe(true);
  });

  it('rejects an unrelated title', () => {
    const v = matches(track('Yesterday', 'The Beatles'), track('Help!', 'The Beatles'));
    expect(v.ok).toBe(false);
    expect(v.reason).toBe('title');
  });

  it('skips the duration gate when a duration is missing', () => {
    const v = matches(
      { title: 'Yesterday', artist: 'The Beatles' },
      { title: 'Yesterday', artist: 'The Beatles' },
    );
    expect(v.ok).toBe(true);
  });
});
