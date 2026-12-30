import { writeAuditEvent } from '@/lib/audit/audit';
import { getGoogleDriveAccessTokenForUser } from '@/lib/auth/google-drive';
import { getAdminSettings } from '@/lib/server/admin-settings';
import { isRateLimited } from '@/lib/server/rate-limit';
import { driveImportSchema } from '@/src/modules/gallery/contracts';
import { GoogleDriveAdapter } from '@/src/modules/gallery/adapters/googleDriveAdapter';
import { galleryService } from '@/src/modules/gallery/services/galleryService';
import { toMobileAlbum, toMobilePhoto } from '@/lib/mobile/gallery';
import { mapMobileGoogleDriveError, noStoreJson } from '@/lib/mobile/google-drive-errors';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

type RouteContext = { params: Promise<{ id: string }> };

export const maxDuration = 300;

const driveAdapter = new GoogleDriveAdapter();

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
    const parsed = driveImportSchema.parse(body);
    const accessToken = await getGoogleDriveAccessTokenForUser(actor.user.id);

    const savedExclusions = Array.isArray(album.driveExcludedFolderIds)
      ? album.driveExcludedFolderIds.filter((v): v is string => typeof v === 'string')
      : [];
    const excludedFolderIds =
      parsed.excludedFolderIds !== undefined
        ? parsed.excludedFolderIds
        : album.driveFolderId === parsed.folderId
          ? savedExclusions
          : [];

    const shouldLinkAlbum =
      parsed.linkAlbumToFolder === true ||
      (!album.driveFolderId && parsed.linkAlbumToFolder !== false);

    type ProfileLinkPlatform =
      | 'instagram'
      | 'facebook'
      | 'tiktok'
      | 'youtube'
      | 'x'
      | 'linkedin'
      | 'website'
      | 'other';
    type ProfileLinkEntry = { platform: ProfileLinkPlatform; url: string };

    let mergedLinksUpdate: { profileLinks: ProfileLinkEntry[] } | undefined;
    {
      const driveLinks = await driveAdapter.readSocioDlLinks({
        accessToken,
        folderId: parsed.folderId,
      });
      if (driveLinks.length > 0) {
        const currentLinks: ProfileLinkEntry[] = Array.isArray(album.profileLinks)
          ? album.profileLinks
              .filter(
                (l): l is { platform: ProfileLinkPlatform; url: string } =>
                  Boolean(l) &&
                  typeof l === 'object' &&
                  !Array.isArray(l) &&
                  typeof (l as { url?: unknown }).url === 'string' &&
                  typeof (l as { platform?: unknown }).platform === 'string',
              )
              .map((l) => ({ platform: l.platform, url: l.url.trim() }))
          : [];
        const seenUrls = new Set(currentLinks.map((l) => l.url.replace(/\/+$/, '').toLowerCase()));
        const additions = driveLinks.filter((l) => {
          const norm = l.url.trim().replace(/\/+$/, '').toLowerCase();
          if (seenUrls.has(norm)) return false;
          seenUrls.add(norm);
          return true;
        });
        if (additions.length > 0) {
          mergedLinksUpdate = {
            profileLinks: [...currentLinks, ...additions].slice(0, 12),
          };
        }
      }
    }

    let updatedAlbum = album;
    if (shouldLinkAlbum || (album.driveFolderId === parsed.folderId && parsed.excludedFolderIds !== undefined)) {
      const targetUploadId =
        parsed.uploadFolderId !== undefined ? parsed.uploadFolderId : album.driveUploadFolderId;
      const verified = await driveAdapter.verifyFolderHierarchy({
        accessToken,
        rootFolderId: parsed.folderId,
        targetFolderId: targetUploadId ?? null,
      });
      const saved = await galleryService.updateAlbum(albumId, {
        driveFolderId: parsed.folderId,
        driveFolderName: parsed.folderName || verified.rootFolder.name,
        ...(parsed.uploadFolderId !== undefined ? { driveUploadFolderId: parsed.uploadFolderId } : {}),
        ...(parsed.excludedFolderIds !== undefined ? { driveExcludedFolderIds: parsed.excludedFolderIds } : {}),
        ...(mergedLinksUpdate ?? {}),
      });
      if (saved) updatedAlbum = saved;
      if (!album.driveFolderId) {
        await writeAuditEvent({
          actorUserId: actor.user.id,
          targetProfileId: actor.profile.id,
          action: 'mobile_album_google_drive_auto_linked',
          targetType: 'album',
          targetId: String(albumId),
          metadata: {
            driveFolderId: parsed.folderId,
            driveFolderName: parsed.folderName || verified.rootFolder.name,
          },
        });
      }
    } else if (mergedLinksUpdate) {
      const saved = await galleryService.updateAlbum(albumId, mergedLinksUpdate);
      if (saved) updatedAlbum = saved;
    }

    const result = await galleryService.importGoogleDriveFolder(albumId, {
      folderId: String(parsed.folderId),
      folderName: parsed.folderName,
      selectedFileIds: parsed.selectedFileIds,
      excludedFolderIds,
      mediaTypeFilter: parsed.mediaTypeFilter,
      accessToken,
    });

    const refreshedAlbum = (await galleryService.getAlbumById(albumId, actor.profile.id, true)) ?? updatedAlbum;

    return noStoreJson(
      {
        importedCount: result.created.length,
        skippedCount: result.skipped.length,
        photos: result.created.map(toMobilePhoto),
        skipped: result.skipped,
        album: toMobileAlbum(refreshedAlbum),
      },
      { status: 201 },
    );
  } catch (error) {
    const mapped = mapMobileGoogleDriveError(error);
    if (mapped) return mapped;
    return mobileErrorResponse(error);
  }
}
