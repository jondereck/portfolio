import { getGoogleDriveAccessTokenForUser } from '@/lib/auth/google-drive';
import { getAdminSettings } from '@/lib/server/admin-settings';
import { isRateLimited } from '@/lib/server/rate-limit';
import { driveImportSchema } from '@/src/modules/gallery/contracts';
import { galleryService } from '@/src/modules/gallery/services/galleryService';
import { toMobilePhoto } from '@/lib/mobile/gallery';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

type RouteContext = { params: Promise<{ id: string }> };

export const maxDuration = 300;

export async function POST(request: Request, context: RouteContext) {
  if (await isRateLimited(request, 'admin-mutation', 60, 60_000)) {
    return Response.json({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return Response.json({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const settings = await getAdminSettings();
    if (!settings.integrations.googleDriveImportEnabled) {
      return Response.json({ error: 'Google Drive imports are disabled.', errorCode: 'DRIVE_DISABLED' }, { status: 403 });
    }

    const albumId = Number((await context.params).id);
    if (!Number.isInteger(albumId) || albumId < 1) {
      return Response.json({ error: 'Invalid album id', errorCode: 'INVALID_ID' }, { status: 400 });
    }

    const album = await galleryService.getAlbumById(albumId, actor.profile.id, true);
    if (!album) {
      return Response.json({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const body = await request.json().catch(() => ({}));
    const parsed = driveImportSchema.parse(body);
    const accessToken = await getGoogleDriveAccessTokenForUser(actor.user.id);

    const result = await galleryService.importGoogleDriveFolder(albumId, {
      folderId: String(parsed.folderId),
      selectedFileIds: parsed.selectedFileIds,
      mediaTypeFilter: parsed.mediaTypeFilter,
      accessToken,
    });

    return Response.json(
      {
        importedCount: result.created.length,
        skippedCount: result.skipped.length,
        photos: result.created.map(toMobilePhoto),
        skipped: result.skipped,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof Error && error.message === 'GOOGLE_DRIVE_NOT_CONNECTED') {
      return Response.json({ error: 'Connect Google Drive before importing.', errorCode: 'GOOGLE_DRIVE_NOT_CONNECTED' }, { status: 403 });
    }
    return mobileErrorResponse(error);
  }
}
