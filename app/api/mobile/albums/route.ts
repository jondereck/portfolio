import { writeAuditEvent } from '@/lib/audit/audit';
import { getGoogleDriveAccessTokenForUser } from '@/lib/auth/google-drive';
import { isRateLimited } from '@/lib/server/rate-limit';
import { albumCreateSchema } from '@/src/modules/gallery/contracts';
import { GoogleDriveAdapter } from '@/src/modules/gallery/adapters/googleDriveAdapter';
import { slugify } from '@/src/modules/gallery/domain/slug';
import { galleryService } from '@/src/modules/gallery/services/galleryService';
import { toMobileAlbum } from '@/lib/mobile/gallery';
import { mapMobileGoogleDriveError, noStoreJson } from '@/lib/mobile/google-drive-errors';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

const driveAdapter = new GoogleDriveAdapter();

export async function GET(request: Request) {
  try {
    const actor = await requireMobileActor(request);
    const albums = await galleryService.listAlbums(actor.profile.id, true);
    return noStoreJson({ albums: albums.map(toMobileAlbum) });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}

export async function POST(request: Request) {
  if (await isRateLimited(request, 'admin-mutation', 120, 60_000)) {
    return noStoreJson({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return noStoreJson({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const parsed = albumCreateSchema.parse({
      ...body,
      slug: slugify(String(body?.slug || body?.name || '')),
    });

    let driveFolderName = parsed.driveFolderName ?? null;
    if (parsed.driveFolderId) {
      const accessToken = await getGoogleDriveAccessTokenForUser(actor.user.id);
      const verified = await driveAdapter.verifyFolderHierarchy({
        accessToken,
        rootFolderId: parsed.driveFolderId,
        targetFolderId: parsed.driveUploadFolderId ?? null,
      });
      driveFolderName = driveFolderName || verified.rootFolder.name;
    }

    const created = await galleryService.createAlbum(actor.profile.id, {
      ...parsed,
      driveFolderName,
    });
    if (!created) {
      return noStoreJson({ error: 'Unable to create album.', errorCode: 'CREATE_FAILED' }, { status: 500 });
    }

    if (parsed.driveFolderId) {
      await writeAuditEvent({
        actorUserId: actor.user.id,
        targetProfileId: actor.profile.id,
        action: 'mobile_album_created_with_google_drive_link',
        targetType: 'album',
        targetId: String(created.id),
        metadata: {
          driveFolderId: parsed.driveFolderId,
          driveFolderName,
          driveUploadFolderId: parsed.driveUploadFolderId ?? null,
          excludedCount: parsed.driveExcludedFolderIds?.length ?? 0,
        },
      });
    }

    return noStoreJson({ album: toMobileAlbum(created) }, { status: 201 });
  } catch (error) {
    const mapped = mapMobileGoogleDriveError(error);
    if (mapped) return mapped;
    return mobileErrorResponse(error);
  }
}
