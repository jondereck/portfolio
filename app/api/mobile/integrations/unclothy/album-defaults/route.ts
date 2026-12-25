import { isRateLimited } from '@/lib/server/rate-limit';
import { getAdminSettings, updateAdminSettings } from '@/lib/server/admin-settings';
import { galleryService } from '@/src/modules/gallery/services/galleryService';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

function parseAlbumId(value: unknown) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export async function GET(request: Request) {
  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return Response.json({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const url = new URL(request.url);
    const albumId = parseAlbumId(url.searchParams.get('albumId'));
    if (!albumId) {
      return Response.json({ error: 'Invalid album id.', errorCode: 'INVALID_ALBUM_ID' }, { status: 400 });
    }

    const album = await galleryService.getAlbumById(albumId, actor.profile.id, true);
    if (!album) {
      return Response.json({ error: 'Album not found.', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const settings = await getAdminSettings();
    const defaults = (settings.integrations as Record<string, unknown>)?.unclothyAlbumDefaults as
      | Record<string, { settings?: Record<string, unknown>; updatedAt?: number }>
      | undefined;
    const entry = defaults?.[`${actor.profile.id}:${albumId}`];

    return Response.json({
      albumId,
      settings: entry?.settings && typeof entry.settings === 'object' ? entry.settings : null,
      updatedAt: typeof entry?.updatedAt === 'number' ? entry.updatedAt : null,
    });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  if (await isRateLimited(request, 'admin-mutation', 120, 60_000)) {
    return Response.json({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return Response.json({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const body = (await request.json().catch(() => null)) as { albumId?: unknown; settings?: unknown } | null;
    const albumId = parseAlbumId(body?.albumId);
    if (!albumId) {
      return Response.json({ error: 'Invalid album id.', errorCode: 'INVALID_ALBUM_ID' }, { status: 400 });
    }
    const incomingSettings =
      body?.settings && typeof body.settings === 'object' && !Array.isArray(body.settings)
        ? (body.settings as Record<string, unknown>)
        : null;
    if (!incomingSettings) {
      return Response.json({ error: 'Settings payload is required.', errorCode: 'MISSING_SETTINGS' }, { status: 400 });
    }

    const album = await galleryService.getAlbumById(albumId, actor.profile.id, true);
    if (!album) {
      return Response.json({ error: 'Album not found.', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const current = await getAdminSettings({ fresh: true });
    const currentDefaults = (current.integrations as Record<string, unknown>)?.unclothyAlbumDefaults;
    const nextDefaults =
      currentDefaults && typeof currentDefaults === 'object' && !Array.isArray(currentDefaults)
        ? { ...(currentDefaults as Record<string, unknown>) }
        : {};

    const updatedAt = Date.now();
    nextDefaults[`${actor.profile.id}:${albumId}`] = {
      settings: incomingSettings,
      updatedAt,
    };

    await updateAdminSettings({
      integrations: { unclothyAlbumDefaults: nextDefaults } as Record<string, unknown>,
    });

    return Response.json({ albumId, settings: incomingSettings, updatedAt });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
