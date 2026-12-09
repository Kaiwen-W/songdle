'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { copyToClipboard } from './share';

/** How long the button reads COPIED before reverting. */
const FEEDBACK_MS = 2000;

/**
 * "Copied" feedback that cleans up after itself.
 *
 * The round result, the daily recall, and the set summary each had their own
 * copy of this with a bare `setTimeout`. Pressing NEXT SONG inside the two-second
 * window unmounted the component with the timer still pending, so the callback
 * set state on something that no longer existed. One owner, one cleanup.
 */
export function useCopyFeedback(text: string) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const copy = useCallback(async () => {
    const ok = await copyToClipboard(text);
    setCopied(ok);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), FEEDBACK_MS);
  }, [text]);

  return { copied, copy };
}
