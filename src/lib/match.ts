/**
 * Fuzzy match guards for audio-resolution tiers 2 and 3 (§4).
 *
 * Tiers 2/3 return *search results*, not identities, so every candidate has to
 * clear three independent gates: a blocklist on the raw strings, independent
 * title/artist similarity thresholds, and a duration sanity check.
 *
 * Tier 1 (ISRC) bypasses all of this — it is identity resolution.
 */

/** Substrings that disqualify a result outright, checked against RAW text. */
const BLOCKED = [
  'karaoke',
  'tribute',
  'made famous by',
  'originally performed',
  'in the style of',
  'cover version',
  'instrumental version',
  'backing track',
];

/**
 * Trailing qualifiers we strip before comparing: "- Remastered 2011",
 * "(Live at Wembley)", "- Radio Edit", "(Deluxe Edition)", "feat. ...".
 */
const SUFFIX_KEYWORDS = [
  'remaster',
  'remastered',
  'live',
  'radio edit',
  'single version',
  'album version',
  'deluxe',
  'expanded',
  'bonus track',
  'mono',
  'stereo',
  'edit',
  'mix',
  'version',
  'anniversary',
  'reissue',
  'feat',
  'featuring',
  'with',
  'from',
  // Observed in real Deezer discographies: a Daft Punk album search returns
  // "Random Access Memories", "(Drumless Edition)", and "(10th Anniversary
  // Edition)" as separate releases. Without "edition" the deduper keeps all three.
  'edition',
  'drumless',
  'explicit',
  'clean',
];

/**
 * Deliberately NOT treated as packaging: "remix", "acoustic", "demo",
 * "instrumental". Those denote a different recording, so stripping them would
 * let the tier-2/3 matcher accept a remix in place of the original — the exact
 * false positive the guards exist to prevent. ("instrumental version" is on the
 * blocklist instead.)
 */

/** Strip accents so "Beyoncé" and "Beyonce" compare equal. */
export function stripDiacritics(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * Drop punctuation while keeping every script's letters and digits.
 *
 * This MUST be Unicode-aware. An `[^a-z0-9\s]` class deletes Japanese,
 * Cyrillic, Greek, and CJK text wholesale, leaving an empty string — and two
 * empty strings score a perfect 1.0 similarity, so every non-Latin title would
 * match every other one. Caught by the non-Latin test in match.test.ts.
 */
const stripPunctuation = (s: string) => s.replace(/[^\p{L}\p{N}\s]/gu, ' ');

/**
 * Compiled once at module scope. `SUFFIX_KEYWORDS` never varies, and
 * `isQualifier` runs per bracketed group per title — building these inline cost
 * 2500 RegExp constructions per 500-track dedupe pass.
 */
const QUALIFIER_RE = SUFFIX_KEYWORDS.map((k) => new RegExp(`\\b${k}\\b`));

/**
 * True when a bracketed/dashed segment is a release qualifier rather than part
 * of the actual title. "(Acoustic)" is a qualifier; "(I Can't Get No)" is not.
 */
function isQualifier(segment: string): boolean {
  const s = segment.toLowerCase();
  return QUALIFIER_RE.some((re) => re.test(s));
}

/**
 * Normalise a title or artist for comparison: drop release qualifiers, accents,
 * and punctuation, then collapse whitespace.
 *
 * NOTE: this destroys the blocklist signal ("(Karaoke Version)" is a qualifier
 * and gets stripped), which is exactly why {@link isBlocked} runs on raw text.
 */
export function normalizeTitle(raw: string): string {
  let s = stripDiacritics(raw);

  // Drop parenthesised/bracketed qualifiers.
  s = s.replace(/[([{]([^)\]}]*)[)\]}]/g, (full, inner: string) =>
    isQualifier(inner) ? ' ' : full,
  );

  // Drop " - <qualifier>" trailing segments.
  const dashParts = s.split(/\s+[-–—]\s+/);
  if (dashParts.length > 1) {
    while (dashParts.length > 1 && isQualifier(dashParts[dashParts.length - 1])) {
      dashParts.pop();
    }
    s = dashParts.join(' - ');
  }

  // Drop a trailing unbracketed "feat. X" / "ft X".
  s = s.replace(/\s+(feat|ft|featuring)\.?\s+.*$/i, ' ');

  return stripPunctuation(s.toLowerCase().replace(/&/g, ' and '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Artists normalise the same way, minus the "feat." trimming. */
export function normalizeArtist(raw: string): string {
  return stripPunctuation(stripDiacritics(raw).toLowerCase().replace(/&/g, ' and '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** True if any raw string trips the karaoke/tribute blocklist. */
export function isBlocked(...rawFields: (string | undefined | null)[]): boolean {
  const hay = rawFields.filter(Boolean).join(' | ').toLowerCase();
  return BLOCKED.some((b) => hay.includes(b));
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array<number>(b.length + 1);

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    prev = curr.slice();
  }
  return prev[b.length];
}

/** Edit-distance similarity in [0,1]. */
export function similarity(a: string, b: string): number {
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  const max = Math.max(a.length, b.length);
  return 1 - levenshtein(a, b) / max;
}

/**
 * Artist similarity, tolerant of collaborator lists: Spotify's "Daft Punk" and
 * Deezer's "Daft Punk & Julian Casablancas" are the same recording, so full
 * containment of one side in the other scores as a match.
 */
export function artistSimilarity(a: string, b: string): number {
  const na = normalizeArtist(a);
  const nb = normalizeArtist(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;

  const [shortSide, longSide] = na.length <= nb.length ? [na, nb] : [nb, na];
  const longTokens = new Set(longSide.split(' '));
  const shortTokens = shortSide.split(' ');
  if (shortTokens.every((t) => longTokens.has(t))) return 1;

  return similarity(na, nb);
}

export const TITLE_THRESHOLD = 0.82;
export const ARTIST_THRESHOLD = 0.75;
/** Reject if durations differ by more than this fraction of the source. */
export const DURATION_TOLERANCE = 0.15;

export interface MatchSubject {
  title: string;
  artist: string;
  /** Milliseconds. Omit to skip the duration gate. */
  durationMs?: number;
  /** Extra raw text (e.g. album name) to run the blocklist over. */
  album?: string;
}

export interface MatchVerdict {
  ok: boolean;
  titleScore: number;
  artistScore: number;
  reason?: 'blocked' | 'title' | 'artist' | 'duration';
}

/**
 * Decide whether a tier-2/3 search result is the same recording as `source`.
 * Title and artist are scored independently and both must clear their own
 * threshold — averaging them lets a perfect title carry a karaoke artist.
 */
export function matches(source: MatchSubject, candidate: MatchSubject): MatchVerdict {
  const sourceTitle = normalizeTitle(source.title);
  const candidateTitle = normalizeTitle(candidate.title);

  // Defence in depth against the empty-string trap: if normalisation ever
  // reduces a title to nothing, refuse rather than scoring "" against "" as a
  // perfect match.
  if (!sourceTitle || !candidateTitle) {
    return { ok: false, titleScore: 0, artistScore: 0, reason: 'title' };
  }

  const titleScore = similarity(sourceTitle, candidateTitle);
  const artistScore = artistSimilarity(source.artist, candidate.artist);
  const base = { titleScore, artistScore };

  // Blocklist runs on raw text, before normalisation strips "(Karaoke Version)".
  if (isBlocked(candidate.title, candidate.artist, candidate.album)) {
    return { ...base, ok: false, reason: 'blocked' };
  }
  if (titleScore < TITLE_THRESHOLD) return { ...base, ok: false, reason: 'title' };
  if (artistScore < ARTIST_THRESHOLD) return { ...base, ok: false, reason: 'artist' };

  if (source.durationMs && candidate.durationMs) {
    const delta = Math.abs(source.durationMs - candidate.durationMs) / source.durationMs;
    if (delta > DURATION_TOLERANCE) return { ...base, ok: false, reason: 'duration' };
  }

  return { ...base, ok: true };
}
