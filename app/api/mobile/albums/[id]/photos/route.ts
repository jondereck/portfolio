import { isRateLimited } from '@/lib/server/rate-limit';
import { parseMultipartOrJson } from '@/lib/server/request-parsing';
import {
  bulkPhotoBlurOverrideSchema,
  gallerySortSchema,
  photoCreateSchema,
} from '@/src/modules/gallery/contracts';
import { galleryService } from '@/src/modules/gallery/services/galleryService';
import { resolveMobileMediaType, toMobileAlbum, toMobilePhoto } from '@/lib/mobile/gallery';
import { isAllowedRemoteMediaUrl } from '@/lib/mobile/safe-media-url';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

type RouteContext = { params: Promise<{ id: string }> };

function parseId(value: string) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function GET(request: Request, context: RouteContext) {
  try {
    const actor = await requireMobileActor(request);
    const albumId = parseId((await context.params).id);
    if (!albumId) {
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

export async function POST(request: Request, context: RouteContext) {
  if (await isRateLimited(request, 'admin-mutation', 120, 60_000)) {
    return Response.json({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return Response.json({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const albumId = parseId((await context.params).id);
    if (!albumId) {
      return Response.json({ error: 'Invalid album id', errorCode: 'INVALID_ID' }, { status: 400 });
    }

    const album = await galleryService.getAlbumById(albumId, actor.profile.id, true);
    if (!album) {
      return Response.json({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const { data, imageFile } = await parseMultipartOrJson(request);
    if (!imageFile) {
      const candidateUrl = typeof data.imageUrl === 'string' ? data.imageUrl : '';
      if (!isAllowedRemoteMediaUrl(candidateUrl)) {
        return Response.json(
          { error: 'Unsupported remote media host.', errorCode: 'UNTRUSTED_MEDIA_URL' },
          { status: 400 },
        );
      }
    }
    const created = imageFile
      ? await galleryService.addUploadedAlbumPhoto(albumId, {
          file: imageFile,
          input: photoCreateSchema.omit({ imageUrl: true }).parse({
            ...data,
            sourceType: data.sourceType || 'upload',
          }),
        })
      : await galleryService.addAlbumPhoto(
          albumId,
          photoCreateSchema.parse({
            ...data,
            imageUrl: typeof data.imageUrl === 'string' ? data.imageUrl : '',
            cloudinaryPublicId: typeof data.cloudinaryPublicId === 'string' ? data.cloudinaryPublicId : undefined,
            sourceType: data.sourceType || 'upload',
          }),
          { profileId: actor.profile.id },
        );

    return Response.json({ photo: toMobilePhoto(created) }, { status: 201 });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  if (await isRateLimited(request, 'admin-mutation', 120, 60_000)) {
    return Response.json({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return Response.json({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const albumId = parseId((await context.params).id);
    if (!albumId) {
      return Response.json({ error: 'Invalid album id', errorCode: 'INVALID_ID' }, { status: 400 });
    }

    const album = await galleryService.getAlbumById(albumId, actor.profile.id, true);
    if (!album) {
      return Response.json({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const body = await request.json().catch(() => ({}));
    const parsed = bulkPhotoBlurOverrideSchema.parse(body);
    const updated = await galleryService.updateAlbumPhotosBlurOverride(albumId, parsed.photoIds, parsed.blurOverride);
    return Response.json({ photos: updated.map(toMobilePhoto) });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
