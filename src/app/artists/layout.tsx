import type { Metadata } from 'next';

/** See `stats/layout.tsx` — client page, so the title lives in the layout. */
export const metadata: Metadata = { title: 'ARTISTS' };

export default function ArtistsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
