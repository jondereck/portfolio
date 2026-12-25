import { isRateLimited } from '@/lib/server/rate-limit';
import { getAdminSettings } from '@/lib/server/admin-settings';
import { RequestValidationError } from '@/lib/server/uploads';
import { getUnclothyTaskSettings } from '@/lib/server/unclothy';
import {
  enqueueUnclothyGenerationTask,
  listUnclothyQueueTasksForUser,
  processUnclothyQueueOnce,
} from '@/lib/server/unclothy-queue';
import { unclothyCreateTaskSchema } from '@/src/modules/gallery/contracts';
import { galleryService } from '@/src/modules/gallery/services/galleryService';
import {
  buildUnclothyProviderSettingsPayload,
  normalizeUnclothyUiSettings,
  sanitizeUnclothyProviderSettings,
} from '@/lib/unclothy-settings';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

export async function GET(request: Request) {
  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return Response.json({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    // Best-effort tick queue when mobile polls so tasks progress even without external cron
    const url = new URL(request.url);
    if (url.searchParams.get('tick') === '1') {
      await processUnclothyQueueOnce().catch(() => undefined);
    }

    const tasks = await listUnclothyQueueTasksForUser(actor.user.id, actor.profile.id);
    return Response.json({ tasks });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}

export async function POST(request: Request) {
  if (await isRateLimited(request, 'admin-mutation', 60, 60_000)) {
    return Response.json({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return Response.json({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const settings = await getAdminSettings();
    if (!settings.integrations.unclothyEnabled) {
      return Response.json({ error: 'Unclothy integration is disabled.', errorCode: 'UNCLOTHY_DISABLED' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const parsed = unclothyCreateTaskSchema.parse(body);

    const album = await galleryService.getAlbumById(parsed.albumId, actor.profile.id, true);
    if (!album) {
      return Response.json({ error: 'Album not found.', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const downloadPayload = await galleryService.getAlbumPhotoDownloadPayload(
      parsed.albumId,
      actor.profile.id,
      parsed.sourcePhotoId,
      true,
    );
    if (!downloadPayload?.photo) {
      return Response.json({ error: 'Source image not found.', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const photo = downloadPayload.photo;
    if (photo.mimeType && !String(photo.mimeType).toLowerCase().startsWith('image/')) {
      throw new RequestValidationError('Selected media must be an image.', 400, undefined, 'UNSUPPORTED_MEDIA_TYPE');
    }

    let settingsEnums: Record<string, unknown> = {};
    try {
      const loaded = await getUnclothyTaskSettings();
      settingsEnums = loaded && typeof loaded === 'object' ? loaded : {};
    } catch (enumError) {
      const detail = enumError instanceof Error ? enumError.message : String(enumError);
      console.warn('[mobile-unclothy] task settings error:', detail);
      throw new RequestValidationError(
        `Unclothy API error: ${detail}`,
        503,
        undefined,
        'UNCLOTHY_SETTINGS_ENUMS_UNAVAILABLE',
        { cause: detail },
      );
    }

    const normalizedUi = normalizeUnclothyUiSettings(parsed.settings ?? {}, settingsEnums);
    const providerPayload = buildUnclothyProviderSettingsPayload(normalizedUi, settingsEnums);
    const { settings: sanitizedSettings, fieldErrors } = sanitizeUnclothyProviderSettings(
      providerPayload,
      settingsEnums,
    );
    if (Object.keys(fieldErrors).length > 0) {
      const firstKey = Object.keys(fieldErrors)[0];
      throw new RequestValidationError(
        `Invalid Unclothy settings. ${fieldErrors[firstKey]?.[0] || 'Invalid value.'}`,
        400,
        fieldErrors as unknown as Record<string, string[]>,
        'UNCLOTHY_INVALID_SETTINGS_ENUM',
      );
    }

    const task = await enqueueUnclothyGenerationTask({
      userId: actor.user.id,
      profileId: actor.profile.id,
      albumId: parsed.albumId,
      sourcePhotoId: parsed.sourcePhotoId,
      settingsSnapshot: sanitizedSettings as unknown as Record<string, unknown>,
    });

    let worker = null;
    try {
      worker = await processUnclothyQueueOnce();
    } catch {
      // Task remains queued safely
    }

    return Response.json(
      { task, taskId: task.id, status: task.status, worker },
      { status: 201 },
    );
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
