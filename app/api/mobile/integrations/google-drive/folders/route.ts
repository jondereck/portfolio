import { z } from 'zod';
import { writeAuditEvent } from '@/lib/audit/audit';
import {
  getGoogleDriveAccessTokenForUser,
  getGoogleDriveConnectionStatusForUser,
  getGoogleDriveWriteAccessTokenForUser,
  isGoogleDriveOAuthConfigured,
} from '@/lib/auth/google-drive';
import { getAdminSettings } from '@/lib/server/admin-settings';
import { isRateLimited } from '@/lib/server/rate-limit';
import { GoogleDriveAdapter } from '@/src/modules/gallery/adapters/googleDriveAdapter';
import { mapMobileGoogleDriveError, noStoreJson } from '@/lib/mobile/google-drive-errors';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

const driveAdapter = new GoogleDriveAdapter();

const createFolderSchema = z.object({
  name: z.string().trim().min(1).max(160),
  parentId: z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/).nullable().optional(),
});

export async function GET(request: Request) {
  if (await isRateLimited(request, 'admin-read', 120, 60_000)) {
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
    if (!isGoogleDriveOAuthConfigured()) {
      return noStoreJson({ error: 'Google Drive OAuth is not configured.', errorCode: 'DRIVE_NOT_CONFIGURED' }, { status: 503 });
    }

    const url = new URL(request.url);
    const parentId = url.searchParams.get('parentId')?.trim() || null;
    const previewPageToken = url.searchParams.get('previewPageToken')?.trim() || null;
    const folderSort = url.searchParams.get('folderSort')?.trim() === 'name' ? 'name' : 'recent';
    const previewPageSizeRaw = Number.parseInt(url.searchParams.get('previewPageSize') || '', 10);
    const previewLimit = Number.isFinite(previewPageSizeRaw) ? Math.min(50, Math.max(4, previewPageSizeRaw)) : 16;

    const [accessToken, connection] = await Promise.all([
      getGoogleDriveAccessTokenForUser(actor.user.id),
      getGoogleDriveConnectionStatusForUser(actor.user.id),
    ]);
    const payload = await driveAdapter.getFolderContext({
      accessToken,
      parentId,
      previewPageToken,
      previewLimit,
      folderSort,
      includeAllPreviews: false,
    });

    return noStoreJson({
      ...payload,
      hasWriteScope: connection.hasWriteScope,
    });
  } catch (error) {
    const mapped = mapMobileGoogleDriveError(error);
    if (mapped) return mapped;
    return mobileErrorResponse(error);
  }
}

export async function POST(request: Request) {
  if (await isRateLimited(request, 'admin-mutation', 30, 60_000)) {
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
    if (!isGoogleDriveOAuthConfigured()) {
      return noStoreJson({ error: 'Google Drive OAuth is not configured.', errorCode: 'DRIVE_NOT_CONFIGURED' }, { status: 503 });
    }

    const body = await request.json().catch(() => ({}));
    const parsed = createFolderSchema.parse(body);
    const accessToken = await getGoogleDriveWriteAccessTokenForUser(actor.user.id);
    const folder = await driveAdapter.createSubfolder({
      accessToken,
      parentFolderId: parsed.parentId ?? null,
      name: parsed.name,
    });

    await writeAuditEvent({
      actorUserId: actor.user.id,
      targetProfileId: actor.profile.id,
      action: 'mobile_google_drive_folder_created',
      targetType: 'google_drive_folder',
      targetId: folder.id,
      metadata: {
        name: folder.name,
        parentId: parsed.parentId ?? null,
      },
    });

    return noStoreJson({ folder }, { status: 201 });
  } catch (error) {
    const mapped = mapMobileGoogleDriveError(error);
    if (mapped) return mapped;
    return mobileErrorResponse(error);
  }
}
