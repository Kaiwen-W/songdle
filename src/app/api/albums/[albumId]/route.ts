import { fetchAlbumTracks } from '@/lib/albums';
import { AppError, toErrorResponse } from '@/lib/errors';

export const dynamic = 'force-dynamic';

/** One album's tracklist. Deezer album ids are numeric; anything else is rejected. */
export async function GET(_req: Request, ctx: { params: Promise<{ albumId: string }> }) {
  try {
    const { albumId } = await ctx.params;
    if (!/^\d+$/.test(albumId)) throw new AppError('bad-input', `album id ${albumId}`);
    return Response.json({ tracks: await fetchAlbumTracks(albumId) });
  } catch (e) {
    return toErrorResponse(e);
  }
}
