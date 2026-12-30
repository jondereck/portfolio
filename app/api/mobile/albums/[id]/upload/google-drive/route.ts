import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getGoogleDriveWriteAccessTokenForUser } from '@/lib/auth/google-drive';
import { getAdminSettings } from '@/lib/server/admin-settings';
import { isRateLimited } from '@/lib/server/rate-limit';
import {
  ALLOWED_AUDIO_MIME_TYPES,
  ALLOWED_IMAGE_MIME_TYPES,
  ALLOWED_VIDEO_MIME_TYPES,
  MAX_AUDIO_FILE_SIZE,
  RequestValidationError,
} from '@/lib/server/uploads';
import { GoogleDriveAdapter } from '@/src/modules/gallery/adapters/googleDriveAdapter';
import { galleryService } from '@/src/modules/gallery/services/galleryService';
import { toMobilePhoto } from '@/lib/mobile/gallery';
import { mapMobileGoogleDriveError, noStoreJson } from '@/lib/mobile/google-drive-errors';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

const driveAdapter = new GoogleDriveAdapter();

// Direct phone -> Google Drive uploads bypass Portfolio server memory & Neon Object Storage,
// allowing full-resolution phone camera photos (up to 25 MB) and videos (up to 250 MB).
const MAX_DRIVE_IMAGE_SIZE = 25 * 1024 * 1024;
const MAX_DRIVE_VIDEO_SIZE = 250 * 1024 * 1024;
const EXTRA_DRIVE_IMAGE_MIMES = new Set(['image/heic', 'image/heif', 'image/jpg']);

const initSchema = z.object({
  filename: z.string().trim().min(1).max(240),
  contentType: z.string().trim().min(1).max(120),
  sizeBytes: z.number().int().positive().max(MAX_DRIVE_VIDEO_SIZE),
  contentHash: z
    .string()
    .trim()
    .length(64)
    .regex(/^[a-f0-9]{64}$/i)
    .optional(),
});

const completeSchema = z.object({
  driveFileId: z.string().trim().min(5).max(200).regex(/^[A-Za-z0-9_-]+$/),
  caption: z.string().trim().max(500).optional(),
  originalFilename: z.string().trim().max(240).optional(),
  dateTaken: z.string().datetime().optional(),
});

function validateDriveUploadMedia(contentType: string, sizeBytes: number) {
  const mime = contentType.trim().toLowerCase();
  if (ALLOWED_IMAGE_MIME_TYPES.has(mime) || EXTRA_DRIVE_IMAGE_MIMES.has(mime)) {
    if (sizeBytes > MAX_DRIVE_IMAGE_SIZE) {
      throw new RequestValidationError(
        'Image must be 25MB or smaller.',
        413,
        undefined,
        'IMAGE_TOO_LARGE',
      );
    }
    return mime;
  }

  if (ALLOWED_VIDEO_MIME_TYPES.has(mime)) {
    if (sizeBytes > MAX_DRIVE_VIDEO_SIZE) {
      throw new RequestValidationError(
        'Video must be 250MB or smaller.',
        413,
        undefined,
        'VIDEO_TOO_LARGE',
      );
    }
    return mime;
  }

  if (ALLOWED_AUDIO_MIME_TYPES.has(mime)) {
    if (sizeBytes > MAX_AUDIO_FILE_SIZE) {
      throw new RequestValidationError(
        'Audio must be 50MB or smaller.',
        413,
        undefined,
        'AUDIO_TOO_LARGE',
      );
    }
    return mime;
  }

  throw new RequestValidationError(
    `Unsupported media type (${contentType}).`,
    400,
    undefined,
    'UNSUPPORTED_MEDIA_TYPE',
  );
}

function parseAlbumId(raw: string) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function POST(request: Request, context: RouteContext) {
  if (await isRateLimited(request, 'admin-mutation', 120, 60_000)) {
    return noStoreJson({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return noStoreJson({ error: 'You are not allowed to upload media.', errorCode: 'FORBIDDEN' }, { status: 403 });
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
        { error: 'This album is not linked to a Google Drive folder.', errorCode: 'ALBUM_NOT_DRIVE_LINKED' },
        { status: 400 },
      );
    }

    const parsed = initSchema.parse(await request.json().catch(() => null));
    const normalizedMime = validateDriveUploadMedia(parsed.contentType, parsed.sizeBytes);

    if (parsed.contentHash) {
      const normalizedHash = parsed.contentHash.toLowerCase();
      const existing = await prisma.albumPhoto.findFirst({
        where: {
          contentHash: normalizedHash,
          album: { profileId: actor.profile.id },
        },
        select: {
          id: true,
          caption: true,
          originalFilename: true,
          album: { select: { id: true, name: true, slug: true } },
        },
      });
      if (existing) {
        const albumLabel = existing.album?.name ? `the album “${existing.album.name}”` : 'another album';
        throw new RequestValidationError(
          `This media already exists in ${albumLabel}. Duplicate uploads are not allowed.`,
          409,
          undefined,
          'DUPLICATE_MEDIA',
          { duplicate: existing },
        );
      }
    }

    const accessToken = await getGoogleDriveWriteAccessTokenForUser(actor.user.id);
    const verifiedFolders = await driveAdapter.verifyFolderHierarchy({
      accessToken,
      rootFolderId: album.driveFolderId,
      targetFolderId: album.driveUploadFolderId ?? null,
    });

    const session = await driveAdapter.createResumableUploadSession({
      accessToken,
      folderId: verifiedFolders.targetFolder.id,
      filename: parsed.filename,
      mimeType: normalizedMime,
      sizeBytes: parsed.sizeBytes,
    });

    return noStoreJson({
      provider: 'gdrive',
      uploadUrl: session.uploadUrl,
      targetFolderId: session.targetFolderId,
      contentType: normalizedMime,
    });
  } catch (error) {
    const mapped = mapMobileGoogleDriveError(error);
    if (mapped) return mapped;
    return mobileErrorResponse(error);
  }
}

export async function PUT(request: Request, context: RouteContext) {
  if (await isRateLimited(request, 'admin-mutation', 120, 60_000)) {
    return noStoreJson({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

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
    if (!album || !album.driveFolderId) {
      return noStoreJson(
        { error: 'Album not found or not linked to Google Drive.', errorCode: 'NOT_FOUND' },
        { status: 404 },
      );
    }

    const parsed = completeSchema.parse(await request.json().catch(() => null));
    const accessToken = await getGoogleDriveWriteAccessTokenForUser(actor.user.id);
    const expectedFolderId = album.driveUploadFolderId || album.driveFolderId;

    const verified = await driveAdapter.verifyUploadedFileInFolder({
      accessToken,
      fileId: parsed.driveFileId,
      expectedParentId: expectedFolderId,
    });

    const parsedDate = parsed.dateTaken || verified.dateTaken;
    const validDateIso =
      parsedDate && !Number.isNaN(new Date(parsedDate).getTime())
        ? new Date(parsedDate).toISOString()
        : undefined;

    const created = await galleryService.addAlbumPhoto(
      albumId,
      {
        imageUrl: verified.imageUrl,
        caption: parsed.caption?.trim() || verified.caption,
        originalFilename: parsed.originalFilename?.trim() || verified.caption,
        mimeType: verified.mimeType,
        fileSizeBytes: verified.sizeBytes ?? undefined,
        contentHash: verified.contentHash,
        dateTaken: validDateIso,
        sourceType: 'gdrive',
        sourceId: verified.sourceId,
      },
      { profileId: actor.profile.id },
    );

    return noStoreJson({ photo: toMobilePhoto(created) }, { status: 201 });
  } catch (error) {
    const mapped = mapMobileGoogleDriveError(error);
    if (mapped) return mapped;
    return mobileErrorResponse(error);
  }
}
