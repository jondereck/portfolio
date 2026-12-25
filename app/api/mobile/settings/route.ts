import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';
import { getAdminSettings, updateAdminSettings } from '@/lib/server/admin-settings';
import { isRateLimited } from '@/lib/server/rate-limit';
import { galleryCmsPreferencesSchema } from '@/lib/validators';

function clampGridColumns(value: unknown) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 3;
  return Math.max(2, Math.min(8, Math.round(parsed)));
}

function toPayload(integrations: Awaited<ReturnType<typeof getAdminSettings>>['integrations']) {
  const mediaFilter = integrations.galleryLastMediaFilter;
  const mediaSort = integrations.galleryLastMediaSort;
  return {
    defaultGalleryView: integrations.defaultGalleryView === 'compact' ? 'compact' : 'cinematic',
    blurUnclothyGenerated: integrations.blurUnclothyGenerated !== false,
    galleryLastMediaFilter:
      mediaFilter === 'images' || mediaFilter === 'videos' || mediaFilter === 'audio' || mediaFilter === 'nsfw'
        ? mediaFilter
        : 'all',
    galleryLastMediaSort:
      mediaSort === 'dateDesc' || mediaSort === 'dateAsc' ? mediaSort : 'custom',
    galleryLastDriveFolderSort: integrations.galleryLastDriveFolderSort === 'name' ? 'name' : 'recent',
    galleryLastMediaGridColumns: clampGridColumns(integrations.galleryLastMediaGridColumns),
  };
}

export async function GET(request: Request) {
  try {
    await requireMobileActor(request);
    const { integrations } = await getAdminSettings();
    return Response.json(toPayload(integrations));
  } catch (error) {
    return mobileErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  if (await isRateLimited(request, 'admin-mutation', 120, 60_000)) {
    return Response.json({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    await requireMobileActor(request);
    const body = await request.json().catch(() => ({}));
    const parsed = galleryCmsPreferencesSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: 'Unable to save gallery preferences.', errorCode: 'INVALID_SETTINGS' }, { status: 400 });
    }

    const updated = await updateAdminSettings({ integrations: parsed.data });
    return Response.json(toPayload(updated.integrations));
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
