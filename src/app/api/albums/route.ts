import { NextRequest } from 'next/server';
import { searchAlbums } from '@/lib/albums';
import { toErrorResponse } from '@/lib/errors';

export const dynamic = 'force-dynamic';

/** Album search for the in-round album lookup. */
export async function GET(req: NextRequest) {
  try {
    const q = req.nextUrl.searchParams.get('q')?.trim();
    if (!q) return Response.json({ albums: [] });
    return Response.json({ albums: await searchAlbums(q) });
  } catch (e) {
    return toErrorResponse(e);
  }
}
