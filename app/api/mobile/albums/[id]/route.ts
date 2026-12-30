import { writeAuditEvent } from '@/lib/audit/audit';
import { getGoogleDriveAccessTokenForUser } from '@/lib/auth/google-drive';
import { isRateLimited } from '@/lib/server/rate-limit';
import { albumUpdateSchema } from '@/src/modules/gallery/contracts';
import { GoogleDriveAdapter } from '@/src/modules/gallery/adapters/googleDriveAdapter';
import { slugify } from '@/src/modules/gallery/domain/slug';
import { galleryService } from '@/src/modules/gallery/services/galleryService';
import { toMobileAlbum } from '@/lib/mobile/gallery';
import { mapMobileGoogleDriveError, noStoreJson } from '@/lib/mobile/google-drive-errors';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

type RouteContext = { params: Promise<{ id: string }> };

const driveAdapter = new GoogleDriveAdapter();

function parseId(value: string) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function GET(request: Request, context: RouteContext) {
  try {
    const actor = await requireMobileActor(request);
    const albumId = parseId((await context.params).id);
    if (!albumId) {
      return noStoreJson({ error: 'Invalid album id', errorCode: 'INVALID_ID' }, { status: 400 });
    }

    const album = await galleryService.getAlbumById(albumId, actor.profile.id, true);
    if (!album) {
      return noStoreJson({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    return noStoreJson({ album: toMobileAlbum(album) });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  if (await isRateLimited(request, 'admin-mutation', 120, 60_000)) {
    return noStoreJson({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return noStoreJson({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const albumId = parseId((await context.params).id);
    if (!albumId) {
      return noStoreJson({ error: 'Invalid album id', errorCode: 'INVALID_ID' }, { status: 400 });
    }

    const existing = await galleryService.getAlbumById(albumId, actor.profile.id, true);
    if (!existing) {
      return noStoreJson({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const body = await request.json().catch(() => ({}));
    const parsed = albumUpdateSchema.parse({
      ...body,
      ...(body?.slug ? { slug: slugify(String(body.slug)) } : {}),
    });

    const nextRootFolderId =
      parsed.driveFolderId !== undefined ? parsed.driveFolderId : existing.driveFolderId;
    const nextUploadFolderId =
      parsed.driveUploadFolderId !== undefined ? parsed.driveUploadFolderId : existing.driveUploadFolderId;
    let resolvedFolderName = parsed.driveFolderName;

    if (
      nextRootFolderId &&
      (parsed.driveFolderId !== undefined || parsed.driveUploadFolderId !== undefined)
    ) {
      const accessToken = await getGoogleDriveAccessTokenForUser(actor.user.id);
      const verified = await driveAdapter.verifyFolderHierarchy({
        accessToken,
        rootFolderId: nextRootFolderId,
        targetFolderId: nextUploadFolderId ?? null,
      });
      if (!resolvedFolderName && parsed.driveFolderId !== undefined) {
        resolvedFolderName = verified.rootFolder.name;
      }
    }

    const updated = await galleryService.updateAlbum(albumId, {
      ...parsed,
      ...(resolvedFolderName !== undefined ? { driveFolderName: resolvedFolderName } : {}),
    });
    if (!updated) {
      return noStoreJson({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    if (
      parsed.driveFolderId !== undefined ||
      parsed.driveUploadFolderId !== undefined ||
      parsed.driveExcludedFolderIds !== undefined
    ) {
      await writeAuditEvent({
        actorUserId: actor.user.id,
        targetProfileId: actor.profile.id,
        action:
          parsed.driveFolderId === null
            ? 'mobile_album_google_drive_unlinked'
            : 'mobile_album_google_drive_link_updated',
        targetType: 'album',
        targetId: String(albumId),
        metadata: {
          driveFolderId: updated.driveFolderId ?? null,
          driveFolderName: updated.driveFolderName ?? null,
          driveUploadFolderId: updated.driveUploadFolderId ?? null,
          excludedCount: Array.isArray(updated.driveExcludedFolderIds)
            ? updated.driveExcludedFolderIds.length
            : 0,
        },
      });
    }

    return noStoreJson({ album: toMobileAlbum(updated) });
  } catch (error) {
    const mapped = mapMobileGoogleDriveError(error);
    if (mapped) return mapped;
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
