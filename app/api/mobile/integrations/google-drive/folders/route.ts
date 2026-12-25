import { getGoogleDriveAccessTokenForUser, isGoogleDriveOAuthConfigured } from '@/lib/auth/google-drive';
import { getAdminSettings } from '@/lib/server/admin-settings';
import { GoogleDriveAdapter } from '@/src/modules/gallery/adapters/googleDriveAdapter';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

const driveAdapter = new GoogleDriveAdapter();

function mapDriveError(error: unknown) {
  if (!(error instanceof Error)) return null;
  if (error.message === 'GOOGLE_DRIVE_NOT_CONNECTED') {
    return Response.json({ error: 'Connect Google Drive in Portfolio web before browsing folders.', errorCode: 'GOOGLE_DRIVE_NOT_CONNECTED' }, { status: 403 });
  }
  if (error.message === 'GOOGLE_DRIVE_RECONNECT_REQUIRED') {
    return Response.json({ error: 'Google Drive access expired. Reconnect in Portfolio web.', errorCode: 'GOOGLE_DRIVE_RECONNECT_REQUIRED' }, { status: 403 });
  }
  if (error.message === 'GOOGLE_DRIVE_TOKEN_REFRESH_FAILED') {
    return Response.json({ error: 'Unable to refresh Google Drive access.', errorCode: 'GOOGLE_DRIVE_TOKEN_REFRESH_FAILED' }, { status: 502 });
  }
  if (error.message.includes('Google Drive folder not found')) {
    return Response.json({ error: error.message, errorCode: 'DRIVE_FOLDER_NOT_FOUND' }, { status: 404 });
  }
  if (error.message.startsWith('Google Drive error:')) {
    return Response.json({ error: error.message, errorCode: 'DRIVE_ERROR' }, { status: 502 });
  }
  return null;
}

export async function GET(request: Request) {
  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return Response.json({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const settings = await getAdminSettings();
    if (!settings.integrations.googleDriveImportEnabled) {
      return Response.json({ error: 'Google Drive imports are disabled.', errorCode: 'DRIVE_DISABLED' }, { status: 403 });
    }
    if (!isGoogleDriveOAuthConfigured()) {
      return Response.json({ error: 'Google Drive OAuth is not configured.', errorCode: 'DRIVE_NOT_CONFIGURED' }, { status: 503 });
    }

    const url = new URL(request.url);
    const parentId = url.searchParams.get('parentId')?.trim() || null;
    const previewPageToken = url.searchParams.get('previewPageToken')?.trim() || null;
    const folderSort = url.searchParams.get('folderSort')?.trim() === 'name' ? 'name' : 'recent';
    const previewPageSizeRaw = Number.parseInt(url.searchParams.get('previewPageSize') || '', 10);
    const previewLimit = Number.isFinite(previewPageSizeRaw) ? Math.min(50, Math.max(4, previewPageSizeRaw)) : 16;

    const accessToken = await getGoogleDriveAccessTokenForUser(actor.user.id);
    const payload = await driveAdapter.getFolderContext({
      accessToken,
      parentId,
      previewPageToken,
      previewLimit,
      folderSort,
      includeAllPreviews: false,
    });

    return Response.json(payload);
  } catch (error) {
    const mapped = mapDriveError(error);
    if (mapped) return mapped;
    return mobileErrorResponse(error);
  }
}
