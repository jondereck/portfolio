import { z } from 'zod';
import { getGoogleDriveAccessTokenForUser } from '@/lib/auth/google-drive';
import { getAdminSettings } from '@/lib/server/admin-settings';
import { isRateLimited } from '@/lib/server/rate-limit';
import { GoogleDriveAdapter } from '@/src/modules/gallery/adapters/googleDriveAdapter';
import { galleryService } from '@/src/modules/gallery/services/galleryService';
import { mapMobileGoogleDriveError, noStoreJson } from '@/lib/mobile/google-drive-errors';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

type RouteContext = { params: Promise<{ id: string }> };

export const maxDuration = 60;

const driveAdapter = new GoogleDriveAdapter();

const mediaIdsSchema = z.object({
  folderId: z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/),
  excludedFolderIds: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
  mediaTypeFilter: z.enum(['all', 'images', 'videos']).optional().default('all'),
});

export async function POST(request: Request, context: RouteContext) {
  if (await isRateLimited(request, 'admin-mutation', 60, 60_000)) {
    return noStoreJson({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return noStoreJson({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const settings = await getAdminSettings();
    if (!settings.integrations.googleDriveImportEnabled) {
      return noStoreJson({ error: 'Google Drive imports are disabled.', errorCode: 'DRIVE_DISABLED' }, { status: 403 });
    }

    const albumId = Number((await context.params).id);
    if (!Number.isInteger(albumId) || albumId < 1) {
      return noStoreJson({ error: 'Invalid album id', errorCode: 'INVALID_ID' }, { status: 400 });
    }

    const album = await galleryService.getAlbumById(albumId, actor.profile.id, true);
    if (!album) {
      return noStoreJson({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const body = await request.json().catch(() => ({}));
    const parsed = mediaIdsSchema.parse(body);
    const savedExclusions = Array.isArray(album.driveExcludedFolderIds)
      ? album.driveExcludedFolderIds.filter((v): v is string => typeof v === 'string')
      : [];
    const excludedFolderIds =
      parsed.excludedFolderIds !== undefined
        ? parsed.excludedFolderIds
        : album.driveFolderId === parsed.folderId
          ? savedExclusions
          : [];

    const accessToken = await getGoogleDriveAccessTokenForUser(actor.user.id);
    const fileIds = await driveAdapter.listFolderMediaIds({
      accessToken,
      folderId: parsed.folderId,
      excludedFolderIds,
      mediaTypeFilter: parsed.mediaTypeFilter,
    });

    return noStoreJson({ fileIds, count: fileIds.length });
  } catch (error) {
    const mapped = mapMobileGoogleDriveError(error);
    if (mapped) return mapped;
    return mobileErrorResponse(error);
  }
}
