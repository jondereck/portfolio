import { isRateLimited } from '@/lib/server/rate-limit';
import { movePhotosSchema } from '@/src/modules/gallery/contracts';
import { galleryService } from '@/src/modules/gallery/services/galleryService';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

type RouteContext = { params: Promise<{ id: string }> };

function parseId(value: string) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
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

    const sourceAlbumId = parseId((await context.params).id);
    if (!sourceAlbumId) {
      return Response.json({ error: 'Invalid album id', errorCode: 'INVALID_ID' }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));
    const parsed = movePhotosSchema.parse(body);

    const sourceAlbum = await galleryService.getAlbumById(sourceAlbumId, actor.profile.id, true);
    if (!sourceAlbum) {
      return Response.json({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const targetAlbum = await galleryService.getAlbumById(parsed.targetAlbumId, actor.profile.id, true);
    if (!targetAlbum) {
      return Response.json({ error: 'Target album not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const result = await galleryService.moveAlbumPhotos(sourceAlbumId, parsed.targetAlbumId, parsed.photoIds);
    return Response.json(result);
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
