'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { Shell, ErrorPanel } from '@/components/Shell';

/**
 * Last-resort boundary for an unhandled render error.
 *
 * Every *expected* failure has typed copy in `lib/errors.ts` and renders through
 * `ErrorPanel`. Without this file the unexpected one dropped the player onto
 * Next's default error page — no cabinet chrome, no way back.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[render]', error);
  }, [error]);

  return (
    <Shell>
      <ErrorPanel
        title="SOMETHING BROKE"
        detail="The cabinet glitched. Try again — if it keeps happening, start a new game from the front page."
      />
      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
        <button
          type="button"
          onClick={reset}
          className="hud flex-1 bg-phosphor px-4 py-3 text-xs text-void hover:bg-phosphor-dim"
        >
          TRY AGAIN
        </button>
        <Link
          href="/"
          className="hud flex-1 bg-bezel bevel px-4 py-3 text-center text-xs text-phosphor-dim hover:text-phosphor"
        >
          NEW GAME
        </Link>
      </div>
    </Shell>
  );
}
