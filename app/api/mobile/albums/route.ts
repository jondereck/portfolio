import { isRateLimited } from '@/lib/server/rate-limit';
import { albumCreateSchema } from '@/src/modules/gallery/contracts';
import { slugify } from '@/src/modules/gallery/domain/slug';
import { galleryService } from '@/src/modules/gallery/services/galleryService';
import { toMobileAlbum } from '@/lib/mobile/gallery';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

export async function GET(request: Request) {
  try {
    const actor = await requireMobileActor(request);
    const albums = await galleryService.listAlbums(actor.profile.id, true);
    return Response.json({ albums: albums.map(toMobileAlbum) });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}

export async function POST(request: Request) {
  if (await isRateLimited(request, 'admin-mutation', 120, 60_000)) {
    return Response.json({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return Response.json({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const parsed = albumCreateSchema.parse({
      ...body,
      slug: slugify(String(body?.slug || body?.name || '')),
    });

    const created = await galleryService.createAlbum(actor.profile.id, parsed);
    if (!created) {
      return Response.json({ error: 'Unable to create album.', errorCode: 'CREATE_FAILED' }, { status: 500 });
    }

    return Response.json({ album: toMobileAlbum(created) }, { status: 201 });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
