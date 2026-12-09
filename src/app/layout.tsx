import type { Metadata } from 'next';
import { Silkscreen, IBM_Plex_Mono } from 'next/font/google';
import { TAGLINE, TITLE } from '@/lib/copy';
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
  // The template lets each route name itself in the tab and in history; every
  // screen used to read a bare "SONGDLE". `/stats` and `/artists` are client
  // components and cannot export metadata themselves, so each has a thin
  // layout that sets only its own title.
  title: { default: TITLE, template: `%s · ${TITLE}` },
  description: TAGLINE,
  // The game's end state is a COPY SCORE button, so shared links are a core
  // path rather than an afterthought — without these they render bare.
  openGraph: { title: TITLE, description: TAGLINE, type: 'website', siteName: TITLE },
  twitter: { card: 'summary', title: TITLE, description: TAGLINE },
};

/**
 * Applies the "reduce effects" preference before first paint.
 *
 * The toggle's own `useEffect` runs after hydration, so a player who turned
 * effects off still got a frame of scanlines, vignette, drift, and chromatic
 * fringing before they were removed — exactly the flicker the toggle exists to
 * prevent. This has to be blocking and inline to beat the first paint. Keep the
 * key in sync with `lib/prefs.ts`.
 */
const APPLY_PREFS = `try{if(localStorage.getItem('songdle:reduce-effects')==='1')document.documentElement.classList.add('reduce-effects')}catch(e){}`;

export default function RootLayout({ children }: LayoutProps<'/'>) {
  return (
    // suppressHydrationWarning: the script above stamps a class onto <html>
    // that the server render cannot know about.
    <html
      lang="en"
      suppressHydrationWarning
      className={`${silkscreen.variable} ${plexMono.variable} h-full`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: APPLY_PREFS }} />
      </head>
      <body className="scanlines min-h-full">{children}</body>
    </html>
  );
}
