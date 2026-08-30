'use client';

import Link from 'next/link';
import { EffectsToggle } from './EffectsToggle';

/** Cabinet chrome shared by every screen. */
export function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="cabinet mx-auto flex min-h-dvh w-full max-w-xl flex-col px-4 py-6">
      <header className="mb-6 flex items-baseline justify-between gap-3">
        <Link href="/" className="hud fringe text-xl text-phosphor sm:text-2xl">
          SONGDLE
        </Link>
        <nav className="flex items-center gap-3">
          <Link href="/stats" className="hud text-[10px] text-phosphor-dim hover:text-phosphor">
            STATS
          </Link>
          <EffectsToggle />
        </nav>
      </header>

      <main className="flex flex-1 flex-col">{children}</main>

      {/* Attribution is required (§14). */}
      <footer className="mt-8 text-center text-[10px] leading-relaxed text-phosphor-dim">
        Metadata and audio previews from Deezer, Spotify, and Apple Music.
        <br />
        Previews are streamed from their origin, never stored.
      </footer>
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
          className="hud mt-3 bg-bezel bevel px-3 py-2 text-[10px] text-phosphor-dim hover:text-phosphor"
        >
          DISMISS
        </button>
      )}
    </div>
  );
}
