import type { Metadata } from 'next';

/** See `stats/layout.tsx` — client page, so the title lives in the layout. */
export const metadata: Metadata = { title: 'PLAYING' };

export default function PlayLayout({ children }: { children: React.ReactNode }) {
  return children;
}
