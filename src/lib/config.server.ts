import 'server-only';

/**
 * Environment-derived configuration.
 *
 * Split out of `config.ts` because that file is imported by client components,
 * which would inline these `process.env` reads into the browser bundle. Nothing
 * here is secret, but "what does the client know" is a question this codebase
 * answers by construction elsewhere (`client-types.ts`, `server-only`), and this
 * keeps that consistent.
 */

export const SPOTIFY_MARKET = process.env.SPOTIFY_MARKET || 'GB';
export const ITUNES_COUNTRY = process.env.ITUNES_COUNTRY || 'GB';

/**
 * Premium-mode remnant, kept deliberately.
 *
 * Premium mode (§5) is cut, so nothing reads this today. It is retained
 * alongside the equally unreachable `fetchPlaylistMeta`/`fetchPlaylistTracks`
 * in `spotify.ts` because both become relevant the moment anyone revisits the
 * Web API path — and because the `127.0.0.1`-not-`localhost` trap it encodes is
 * expensive to rediscover.
 *
 * Derived from a fixed constant, never from the incoming request URL — a
 * mismatch between the browsed host and the registered URI produces a failure
 * that looks like bad credentials (§5).
 */
export const SPOTIFY_REDIRECT_URI =
  process.env.SPOTIFY_REDIRECT_URI || 'http://127.0.0.1:3000/api/auth/callback';
