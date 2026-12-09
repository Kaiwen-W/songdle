import type { Metadata } from 'next';

/**
 * The page itself is a client component and cannot export metadata, so the tab
 * title lives here. Composes with the root layout's `%s · SONGDLE` template.
 */
export const metadata: Metadata = { title: 'STATS' };

export default function StatsLayout({ children }: { children: React.ReactNode }) {
  return children;
}
