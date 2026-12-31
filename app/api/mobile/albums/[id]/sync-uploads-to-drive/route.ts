import { createHash } from 'node:crypto';
import { PhotoSourceType } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { writeAuditEvent } from '@/lib/audit/audit';
import { getGoogleDriveWriteAccessTokenForUser } from '@/lib/auth/google-drive';
import { getAdminSettings } from '@/lib/server/admin-settings';
import {
  deleteObjectByKey,
  resolveStorageProvider,
  STORAGE_PROVIDER_NEON,
} from '@/lib/server/object-storage';
import { isRateLimited } from '@/lib/server/rate-limit';
import { GoogleDriveAdapter } from '@/src/modules/gallery/adapters/googleDriveAdapter';
import { galleryService } from '@/src/modules/gallery/services/galleryService';
import { toMobileAlbum } from '@/lib/mobile/gallery';
import { mapMobileGoogleDriveError, noStoreJson } from '@/lib/mobile/google-drive-errors';
import { isAllowedRemoteMediaUrl } from '@/lib/mobile/safe-media-url';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

export const runtime = 'nodejs';
export const maxDuration = 300;

type RouteContext = { params: Promise<{ id: string }> };

const driveAdapter = new GoogleDriveAdapter();

const batchSchema = z.object({
  photoIds: z.array(z.number().int().positive()).min(1).max(10).optional(),
  limit: z.number().int().min(1).max(10).optional().default(4),
});

function parseAlbumId(raw: string) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function fallbackFilenameForPhoto(photo: {
  id: number;
  originalFilename: string | null;
  caption: string | null;
  mimeType: string | null;
}) {
  const candidate = (photo.originalFilename || photo.caption || '').trim();
  if (candidate && /\.[a-z0-9]{2,5}$/i.test(candidate)) {
    return candidate.slice(0, 200);
  }
  const mime = (photo.mimeType || '').toLowerCase();
  const ext =
    mime === 'image/png'
      ? 'png'
      : mime === 'image/webp'
        ? 'webp'
        : mime === 'image/gif'
          ? 'gif'
          : mime === 'video/mp4'
            ? 'mp4'
            : mime === 'video/quicktime'
              ? 'mov'
              : mime === 'video/webm'
                ? 'webm'
                : 'jpg';
  const base = candidate ? candidate.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120) : `velora_${photo.id}`;
  return `${base}.${ext}`;
}

export async function GET(request: Request, context: RouteContext) {
  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return noStoreJson({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const albumId = parseAlbumId((await context.params).id);
    if (!albumId) {
      return noStoreJson({ error: 'Invalid album id', errorCode: 'INVALID_ID' }, { status: 400 });
    }

    const album = await galleryService.getAlbumById(albumId, actor.profile.id, true);
    if (!album) {
      return noStoreJson({ error: 'Album not found.', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const pending = await prisma.albumPhoto.findMany({
      where: { albumId, sourceType: PhotoSourceType.upload },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });

    return noStoreJson({
      pendingPhotoIds: pending.map((p) => p.id),
      totalCount: pending.length,
    });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}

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
      return noStoreJson({ error: 'Google Drive integration is disabled.', errorCode: 'DRIVE_DISABLED' }, { status: 403 });
    }

    const albumId = parseAlbumId((await context.params).id);
    if (!albumId) {
      return noStoreJson({ error: 'Invalid album id', errorCode: 'INVALID_ID' }, { status: 400 });
    }

    const album = await galleryService.getAlbumById(albumId, actor.profile.id, true);
    if (!album) {
      return noStoreJson({ error: 'Album not found.', errorCode: 'NOT_FOUND' }, { status: 404 });
    }
    if (!album.driveFolderId) {
      return noStoreJson(
        { error: 'Link a Google Drive folder to this album before pushing uploads.', errorCode: 'ALBUM_NOT_DRIVE_LINKED' },
        { status: 400 },
      );
    }

    const parsed = batchSchema.parse(await request.json().catch(() => ({})));
    const accessToken = await getGoogleDriveWriteAccessTokenForUser(actor.user.id);
    const verifiedFolders = await driveAdapter.verifyFolderHierarchy({
      accessToken,
      rootFolderId: album.driveFolderId,
      targetFolderId: album.driveUploadFolderId ?? null,
    });

    const candidates = await prisma.albumPhoto.findMany({
      where: {
        albumId,
        sourceType: PhotoSourceType.upload,
        ...(parsed.photoIds ? { id: { in: parsed.photoIds } } : {}),
      },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      take: parsed.photoIds ? parsed.photoIds.length : parsed.limit,
    });

    if (candidates.length === 0) {
      return noStoreJson({
        processedCount: 0,
        uploadedCount: 0,
        relinkedCount: 0,
        freedNeonCount: 0,
        remainingCount: 0,
        errors: [],
        album: toMobileAlbum(album),
      });
    }

    const excludedFolderIds = Array.isArray(album.driveExcludedFolderIds)
      ? album.driveExcludedFolderIds.filter((v): v is string => typeof v === 'string')
      : [];
    const driveChecksumMap = await driveAdapter.listFolderChecksumMap({
      accessToken,
      folderId: album.driveFolderId,
      excludedFolderIds,
    });

    let uploadedCount = 0;
    let relinkedCount = 0;
    let freedNeonCount = 0;
    const errors: Array<{ photoId: number; reason: string }> = [];

    for (const photo of candidates) {
      try {
        let downloadedBuffer: Buffer | null = null;
        let contentHash =
          typeof photo.contentHash === 'string' && /^[a-f0-9]{64}$/i.test(photo.contentHash)
            ? photo.contentHash.toLowerCase()
            : null;

        const downloadExistingBytes = async (): Promise<{ buffer: Buffer; mimeType: string }> => {
          if (!isAllowedRemoteMediaUrl(photo.imageUrl)) {
            throw new Error('Stored media URL failed remote host safety check.');
          }
          const resp = await fetch(photo.imageUrl, { cache: 'no-store' });
          if (!resp.ok) {
            throw new Error(`Unable to fetch existing uploaded file (HTTP ${resp.status}).`);
          }
          const arr = await resp.arrayBuffer();
          const buf = Buffer.from(arr);
          const mimeType =
            photo.mimeType?.trim() || resp.headers.get('content-type')?.split(';')[0]?.trim() || 'image/jpeg';
          return { buffer: buf, mimeType };
        };

        let resolvedMime = photo.mimeType?.trim() || 'image/jpeg';
        if (!contentHash) {
          const fetched = await downloadExistingBytes();
          downloadedBuffer = fetched.buffer;
          resolvedMime = fetched.mimeType;
          contentHash = createHash('sha256').update(downloadedBuffer).digest('hex');
        }

        const oldProvider = resolveStorageProvider({
          storageProvider: photo.storageProvider,
          cloudinaryPublicId: photo.cloudinaryPublicId,
          imageUrl: photo.imageUrl,
        });
        const oldStorageKey = photo.storageKey?.trim() || null;

        const freeOldNeonObjectIfUnreferenced = async () => {
          if (oldProvider === STORAGE_PROVIDER_NEON && oldStorageKey) {
            const remainingRefs = await prisma.albumPhoto.count({
              where: { storageKey: oldStorageKey },
            });
            if (remainingRefs === 0) {
              const deleted = await deleteObjectByKey(oldStorageKey);
              if (deleted) freedNeonCount += 1;
            }
          }
        };

        const deduplicateIntoExistingAlbumPhoto = async (keepPhotoId: number) => {
          await prisma.album.updateMany({
            where: { id: albumId, coverPhotoId: photo.id },
            data: { coverPhotoId: keepPhotoId },
          });
          await prisma.albumPhoto.delete({ where: { id: photo.id } });
          await freeOldNeonObjectIfUnreferenced();
          relinkedCount += 1;
        };

        // Guard against @@unique([albumId, contentHash]) when an upload row originally had null/stale contentHash
        // and another row in the same album already holds this contentHash.
        const sameAlbumDup = await prisma.albumPhoto.findFirst({
          where: {
            albumId,
            id: { not: photo.id },
            contentHash,
          },
          select: { id: true },
        });
        if (sameAlbumDup) {
          await deduplicateIntoExistingAlbumPhoto(sameAlbumDup.id);
          continue;
        }

        const existingInDrive = driveChecksumMap.get(contentHash);
        let targetDriveSourceId: string | null = null;
        let targetDriveImageUrl: string | null = null;

        if (existingInDrive) {
          const sameAlbumDriveDup = await prisma.albumPhoto.findFirst({
            where: {
              albumId,
              id: { not: photo.id },
              sourceType: PhotoSourceType.gdrive,
              sourceId: existingInDrive.sourceId,
            },
            select: { id: true },
          });
          if (sameAlbumDriveDup) {
            await deduplicateIntoExistingAlbumPhoto(sameAlbumDriveDup.id);
            continue;
          }

          const conflict = await prisma.albumPhoto.findFirst({
            where: {
              id: { not: photo.id },
              sourceType: PhotoSourceType.gdrive,
              sourceId: existingInDrive.sourceId,
              album: { profileId: actor.profile.id },
            },
            select: { id: true },
          });
          if (!conflict) {
            targetDriveSourceId = existingInDrive.sourceId;
            targetDriveImageUrl = existingInDrive.imageUrl;
            relinkedCount += 1;
          }
        }

        if (!targetDriveSourceId || !targetDriveImageUrl) {
          if (!downloadedBuffer) {
            const fetched = await downloadExistingBytes();
            downloadedBuffer = fetched.buffer;
            resolvedMime = fetched.mimeType;
          }

          const uploaded = await driveAdapter.uploadBufferToFolder({
            accessToken,
            folderId: verifiedFolders.targetFolder.id,
            filename: fallbackFilenameForPhoto(photo),
            mimeType: resolvedMime,
            buffer: downloadedBuffer,
          });

          targetDriveSourceId = uploaded.sourceId;
          targetDriveImageUrl = uploaded.imageUrl;
          if (uploaded.contentHash) {
            contentHash = uploaded.contentHash;
            driveChecksumMap.set(contentHash, uploaded);

            const postUploadDup = await prisma.albumPhoto.findFirst({
              where: {
                albumId,
                id: { not: photo.id },
                contentHash,
              },
              select: { id: true },
            });
            if (postUploadDup) {
              await deduplicateIntoExistingAlbumPhoto(postUploadDup.id);
              continue;
            }
          }
          uploadedCount += 1;
        }

        await prisma.albumPhoto.update({
          where: { id: photo.id },
          data: {
            sourceType: PhotoSourceType.gdrive,
            sourceId: targetDriveSourceId,
            imageUrl: targetDriveImageUrl,
            contentHash,
            mimeType: resolvedMime,
            storageProvider: null,
            storageKey: null,
            cloudinaryPublicId: null,
          },
        });

        await freeOldNeonObjectIfUnreferenced();
      } catch (err) {
        errors.push({
          photoId: photo.id,
          reason: err instanceof Error ? err.message : 'Failed to push photo to Google Drive.',
        });
      }
    }

    const [remainingCount, refreshedAlbum] = await Promise.all([
      prisma.albumPhoto.count({
        where: { albumId, sourceType: PhotoSourceType.upload },
      }),
      galleryService.getAlbumById(albumId, actor.profile.id, true),
    ]);

    await writeAuditEvent({
      actorUserId: actor.user.id,
      targetProfileId: actor.profile.id,
      action: 'mobile_push_uploads_to_google_drive',
      targetType: 'album',
      targetId: String(albumId),
      metadata: {
        processedCount: candidates.length,
        uploadedCount,
        relinkedCount,
        freedNeonCount,
        errorCount: errors.length,
        remainingCount,
      },
    });

    return noStoreJson({
      processedCount: candidates.length,
      uploadedCount,
      relinkedCount,
      freedNeonCount,
      remainingCount,
      errors,
      album: toMobileAlbum(refreshedAlbum ?? album),
    });
  } catch (error) {
    const mapped = mapMobileGoogleDriveError(error);
    if (mapped) return mapped;
    return mobileErrorResponse(error);
  }
}
