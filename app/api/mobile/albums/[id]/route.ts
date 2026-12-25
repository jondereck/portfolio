import { isRateLimited } from '@/lib/server/rate-limit';
import { albumUpdateSchema } from '@/src/modules/gallery/contracts';
import { slugify } from '@/src/modules/gallery/domain/slug';
import { galleryService } from '@/src/modules/gallery/services/galleryService';
import { toMobileAlbum } from '@/lib/mobile/gallery';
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

    const album = await galleryService.getAlbumById(albumId, actor.profile.id, true);
    if (!album) {
      return Response.json({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    return Response.json({ album: toMobileAlbum(album) });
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

    const existing = await galleryService.getAlbumById(albumId, actor.profile.id, true);
    if (!existing) {
      return Response.json({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const body = await request.json().catch(() => ({}));
    const parsed = albumUpdateSchema.parse({
      ...body,
      ...(body?.slug ? { slug: slugify(String(body.slug)) } : {}),
    });

    const updated = await galleryService.updateAlbum(albumId, parsed);
    if (!updated) {
      return Response.json({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    return Response.json({ album: toMobileAlbum(updated) });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  if (await isRateLimited(request, 'admin-mutation', 120, 60_000)) {
    return Response.json({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.delete) {
      return Response.json({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const albumId = parseId((await context.params).id);
    if (!albumId) {
      return Response.json({ error: 'Invalid album id', errorCode: 'INVALID_ID' }, { status: 400 });
    }

    const existing = await galleryService.getAlbumById(albumId, actor.profile.id, true);
    if (!existing) {
      return Response.json({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    await galleryService.deleteAlbum(albumId);
    return Response.json({ success: true });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
