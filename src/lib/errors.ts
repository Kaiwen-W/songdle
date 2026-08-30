/**
 * Typed failures, so every error state in §10 gets real copy instead of a
 * generic "something went wrong".
 */

export type ErrorCode =
  | 'bad-input'
  | 'playlist-not-found'
  | 'playlist-private'
  | 'playlist-editorial'
  | 'playlist-empty'
  | 'no-artists'
  | 'build-out-of-sequence'
  | 'no-playable-tracks'
  | 'rate-limited'
  | 'round-not-found'
  | 'round-over'
  | 'upstream'
  | 'not-configured';

/** Player-facing copy. Kept here so the same failure reads identically everywhere. */
export const ERROR_COPY: Record<ErrorCode, { title: string; detail: string }> = {
  'bad-input': {
    title: 'NOT A PLAYLIST LINK',
    detail:
      'Paste a Spotify or Deezer playlist link, a spotify:playlist: URI, or a 22-character playlist ID.',
  },
  'playlist-not-found': {
    title: 'NO SUCH PLAYLIST',
    detail: 'That playlist does not exist, or the link is mistyped.',
  },
  'playlist-private': {
    title: 'PLAYLIST IS PRIVATE',
    detail: 'This playlist is not public. Open it in Spotify and set it to public, then try again.',
  },
  'playlist-editorial': {
    title: 'SPOTIFY-OWNED PLAYLIST',
    detail:
      'Spotify blocks apps from reading its own editorial playlists — Today’s Top Hits, ' +
      'Discover Weekly, Release Radar, artist radio. Use a playlist made by a person.',
  },
  'playlist-empty': {
    title: 'NOTHING IN HERE',
    detail: 'That playlist has no playable tracks in it — only local files, podcasts, or nothing at all.',
  },
  'no-artists': {
    title: 'NO ARTISTS',
    detail: 'Pick at least one artist — up to ten.',
  },
  'build-out-of-sequence': {
    title: 'BUILD INTERRUPTED',
    detail: 'That pool build lost its place. Start it again from the artist picker.',
  },
  'no-playable-tracks': {
    title: 'NO AUDIO FOUND',
    detail: 'None of the tracks tried could be matched to a playable preview. Try a different pool.',
  },
  'rate-limited': {
    title: 'SLOW DOWN',
    detail: 'The music services are rate-limiting us. Wait a few seconds and try again.',
  },
  'round-not-found': {
    title: 'ROUND EXPIRED',
    detail: 'This round is no longer available. Starting a fresh one.',
  },
  'round-over': { title: 'ROUND OVER', detail: 'This round has already finished.' },
  upstream: { title: 'SERVICE UNAVAILABLE', detail: 'A music service failed to respond. Try again shortly.' },
  'not-configured': {
    title: 'NOT CONFIGURED',
    detail: 'Spotify credentials are missing on the server. Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET.',
  },
};

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    /** Extra context for logs; never shown to the player. */
    message?: string,
    readonly status = 400,
  ) {
    super(message ?? code);
    this.name = 'AppError';
  }

  toResponse() {
    const copy = ERROR_COPY[this.code];
    return Response.json({ error: this.code, ...copy }, { status: this.status });
  }
}

/** Convert anything thrown in a route handler into a typed JSON response. */
export function toErrorResponse(e: unknown): Response {
  if (e instanceof AppError) return e.toResponse();
  console.error('[unhandled]', e);
  return Response.json({ error: 'upstream', ...ERROR_COPY.upstream }, { status: 500 });
}
