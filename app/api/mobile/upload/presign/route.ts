import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { getCloudinaryFolderPath } from '@/lib/server/admin-settings';
import { createPresignedUpload, isObjectStorageConfigured } from '@/lib/server/object-storage';
import { isRateLimited } from '@/lib/server/rate-limit';
import { RequestValidationError } from '@/lib/server/uploads';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

export const runtime = 'nodejs';

const bodySchema = z.object({
  filename: z.string().trim().min(1).max(300),
  contentType: z.string().trim().min(1).max(120),
  albumId: z.number().int().positive().optional(),
  contentHash: z.string().trim().length(64).optional(),
  folder: z.string().trim().max(300).optional(),
});

export async function POST(request: Request) {
  if (await isRateLimited(request, 'admin-mutation', 120, 60_000)) {
    return Response.json({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return Response.json({ error: 'You are not allowed to upload media.', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const json = await request.json().catch(() => null);
    const parsed = bodySchema.parse(json);

    // Pre-upload no-duplicate guard across ALL albums in this profile before signing/uploading bytes
    if (parsed.contentHash) {
      const existing = await prisma.albumPhoto.findFirst({
        where: {
          contentHash: parsed.contentHash,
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

    if (!isObjectStorageConfigured()) {
      throw new RequestValidationError(
        'Neon Object Storage is not configured.',
        500,
        undefined,
        'OBJECT_STORAGE_NOT_CONFIGURED',
      );
    }

    const folder =
      parsed.folder?.trim() ||
      (parsed.albumId ? `portfolio/gallery/${parsed.albumId}` : await getCloudinaryFolderPath('uploads'));

    const signed = await createPresignedUpload({
      folder,
      contentType: parsed.contentType,
      filename: parsed.filename,
    });

    return Response.json({
      provider: signed.provider,
      storageKey: signed.storageKey,
      uploadUrl: signed.uploadUrl,
      publicUrl: signed.publicUrl,
      contentType: signed.contentType,
      cacheControl: 'public, max-age=31536000, immutable',
      bucket: signed.bucket,
    });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
