import { gallerySortSchema } from '@/src/modules/gallery/contracts';
import { galleryService } from '@/src/modules/gallery/services/galleryService';
import { resolveMobileMediaType, toMobileAlbum, toMobilePhoto } from '@/lib/mobile/gallery';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  try {
    const actor = await requireMobileActor(request);
    const albumId = Number((await context.params).id);
    if (!Number.isInteger(albumId) || albumId < 1) {
      return Response.json({ error: 'Invalid album id', errorCode: 'INVALID_ID' }, { status: 400 });
    }

    const url = new URL(request.url);
    const sort = gallerySortSchema.parse(url.searchParams.get('sort') ?? 'custom');
    const result = await galleryService.listAlbumPhotos(albumId, actor.profile.id, sort, true);
    if (!result) {
      return Response.json({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    let photosCount = 0;
    let videosCount = 0;
    let audioCount = 0;
    const photos = result.photos.map((photo) => {
      const kind = resolveMobileMediaType(photo);
      if (kind === 'audio') audioCount += 1;
      else if (kind === 'video') videosCount += 1;
      else photosCount += 1;
      return toMobilePhoto(photo);
    });

    return Response.json({
      album: toMobileAlbum({
        ...result.album,
        mediaCount: {
          photos: photosCount,
          videos: videosCount,
          audio: audioCount,
        },
      }),
      photos,
    });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
