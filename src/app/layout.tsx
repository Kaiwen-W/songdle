import type { Metadata } from 'next';
import { Silkscreen, IBM_Plex_Mono } from 'next/font/google';
import './globals.css';

/**
 * Display/HUD face. Restricted to headings, the timer readout, and button
 * labels — pixel faces are illegible in paragraphs (§9).
 *
 * Departure Mono is the stronger aesthetic choice but is not on Google Fonts
 * and would need self-hosting, so Silkscreen it is.
 */
const silkscreen = Silkscreen({
  variable: '--font-silkscreen',
  subsets: ['latin'],
  weight: ['400', '700'],
  display: 'swap',
});

/** Body, song titles, autocomplete — must be readable at a glance (§9). */
const plexMono = IBM_Plex_Mono({
  variable: '--font-plex-mono',
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'SONGDLE',
  description: 'Name the song from a tenth of a second.',
};

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" className={`${silkscreen.variable} ${plexMono.variable} h-full`}>
      <body className="scanlines min-h-full">{children}</body>
    </html>
  );
}
