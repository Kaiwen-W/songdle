'use client';

import Link from 'next/link';
import { EffectsToggle } from './EffectsToggle';

/**
 * Cabinet chrome shared by every screen.
 *
 * `footer` is opt-in rather than automatic. The attribution is required once per
 * session, not once per round, and on the play screen its two lines were part of
 * what pushed the guess input off a short viewport.
 */
export function Shell({
  children,
  footer = false,
}: {
  children: React.ReactNode;
  footer?: boolean;
}) {
  return (
    <div className="cabinet mx-auto flex min-h-dvh w-full max-w-xl flex-col px-4 py-6">
      <header className="mb-6 flex items-baseline justify-between gap-3">
        <Link href="/" className="hud fringe text-xl text-phosphor sm:text-2xl">
          SONGDLE
        </Link>
        {/* -mr-2 keeps the 44px touch targets from pushing the row off-axis. */}
        <nav className="-mr-2 flex items-center gap-1">
          <Link
            href="/stats"
            className="hud flex min-h-11 items-center px-2 text-[11px] text-phosphor-dim
                       hover:text-phosphor"
          >
            STATS
          </Link>
          <EffectsToggle />
        </nav>
      </header>

      <main className="flex flex-1 flex-col">{children}</main>

      {/* Attribution is required (§14). */}
      {footer && (
        <footer className="mt-8 text-center text-[11px] leading-relaxed text-phosphor-dim">
          Metadata and audio previews from Deezer, Spotify, and Apple Music.
          <br />
          Previews are streamed from their origin, never stored.
        </footer>
      )}
    </div>
  );
}

/** Typed error panel with real copy per failure (§10). */
export function ErrorPanel({
  title,
  detail,
  onDismiss,
}: {
  title: string;
  detail: string;
  onDismiss?: () => void;
}) {
  return (
    <div role="alert" className="panel border-magenta p-4">
      <p className="hud mb-1 text-sm text-magenta">{title}</p>
      <p className="text-sm text-phosphor-dim">{detail}</p>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="hud mt-3 min-h-11 bg-bezel bevel px-3 py-2 text-[11px] text-phosphor-dim
                     hover:text-phosphor"
        >
          DISMISS
        </button>
      )}
    </div>
  );
}

/**
 * Destructive-action confirm in the cabinet's own language.
 *
 * Replaces `window.confirm()`, which dropped an OS dialog into a screen that
 * art-directs everything else down to the scanlines.
 */
export function ConfirmPanel({
  title,
  detail,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  title: string;
  detail: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div role="alertdialog" aria-label={title} className="panel border-magenta p-4">
      <p className="hud mb-1 text-sm text-magenta">{title}</p>
      <p className="text-sm text-phosphor-dim">{detail}</p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <button
          type="button"
          onClick={onConfirm}
          className="hud min-h-11 flex-1 bg-magenta px-3 py-2 text-[11px] text-void
                     hover:opacity-80"
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          onClick={onCancel}
          autoFocus
          className="hud min-h-11 flex-1 bg-bezel bevel px-3 py-2 text-[11px] text-phosphor-dim
                     hover:text-phosphor"
        >
          CANCEL
        </button>
      </div>
    </div>
  );
}
