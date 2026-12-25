import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { isRateLimited } from '@/lib/server/rate-limit';
import { galleryService } from '@/src/modules/gallery/services/galleryService';
import { toMobilePhoto } from '@/lib/mobile/gallery';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

type RouteContext = { params: Promise<{ id: string; photoId: string }> };

const patchSchema = z.object({
  blurOverride: z.enum(['auto', 'force_blur', 'force_unblur']).optional(),
  caption: z.string().trim().max(500).nullable().optional(),
});

function parseId(value: string) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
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

    const { id: idParam, photoId: photoIdParam } = await context.params;
    const albumId = parseId(idParam);
    const photoId = parseId(photoIdParam);
    if (!albumId || !photoId) {
      return Response.json({ error: 'Invalid id', errorCode: 'INVALID_ID' }, { status: 400 });
    }

    const album = await galleryService.getAlbumById(albumId, actor.profile.id, true);
    if (!album) {
      return Response.json({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const body = await request.json().catch(() => ({}));
    const parsed = patchSchema.parse(body);

    const existing = await prisma.albumPhoto.findFirst({ where: { id: photoId, albumId } });
    if (!existing) {
      return Response.json({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const updated = await prisma.albumPhoto.update({
      where: { id: photoId },
      data: {
        ...(parsed.blurOverride !== undefined ? { blurOverride: parsed.blurOverride } : {}),
        ...(parsed.caption !== undefined ? { caption: parsed.caption } : {}),
      },
    });

    return Response.json({ photo: toMobilePhoto(updated) });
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

    const { id: idParam, photoId: photoIdParam } = await context.params;
    const albumId = parseId(idParam);
    const photoId = parseId(photoIdParam);
    if (!albumId || !photoId) {
      return Response.json({ error: 'Invalid id', errorCode: 'INVALID_ID' }, { status: 400 });
    }

    const album = await galleryService.getAlbumById(albumId, actor.profile.id, true);
    if (!album) {
      return Response.json({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    await galleryService.removeAlbumPhoto(albumId, photoId);
    return Response.json({ success: true });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
