import { NextRequest } from 'next/server';
import { searchArtists } from '@/lib/artists';
import { toErrorResponse } from '@/lib/errors';
import type { Source } from '@/lib/types';

export const dynamic = 'force-dynamic';

/** Artist autocomplete for the artist picker (§8). */
export async function GET(req: NextRequest) {
  try {
    const q = req.nextUrl.searchParams.get('q')?.trim();
    const source = (req.nextUrl.searchParams.get('source') as Source) || 'dz';
    if (!q) return Response.json({ artists: [] });
    return Response.json({ artists: await searchArtists(q, source) });
  } catch (e) {
    return toErrorResponse(e);
  }
}
