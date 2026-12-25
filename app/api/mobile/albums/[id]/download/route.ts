import { Readable } from 'node:stream';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';
import { buildAlbumZipFilename, createAlbumZipStream } from '@/lib/server/gallery-downloads';
import { isRateLimited } from '@/lib/server/rate-limit';
import { galleryService } from '@/src/modules/gallery/services/galleryService';

export const runtime = 'nodejs';

type RouteContext = { params: Promise<{ id: string }> };

const parseId = (value: string) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

export async function GET(request: Request, context: RouteContext) {
  if (await isRateLimited(request, 'admin-download', 40, 60_000)) {
    return Response.json({ error: 'Too many download requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const actor = await requireMobileActor(request);
    const albumId = parseId((await context.params).id);
    if (!albumId) {
      return Response.json({ error: 'Invalid album id', errorCode: 'INVALID_ID' }, { status: 400 });
    }

    const payload = await galleryService.getAlbumDownloadPayload(albumId, actor.profile.id, true);
    if (!payload) {
      return Response.json({ error: 'Not found', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    const url = new URL(request.url);
    const filename = buildAlbumZipFilename(payload.album.slug);
    if (url.searchParams.get('manifest') === '1') {
      return Response.json({
        albumId,
        slug: payload.album.slug,
        filename,
        includedCount: payload.downloadablePhotos.length,
        skippedCount: payload.skippedPhotos.length,
      });
    }

    const zip = await createAlbumZipStream(payload.downloadablePhotos);
    const headers = new Headers({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'no-store',
      'X-Download-Included-Count': String(payload.downloadablePhotos.length),
      'X-Download-Skipped-Count': String(payload.skippedPhotos.length),
    });

    const stream = Readable.toWeb(zip.stream) as ReadableStream<Uint8Array>;
    return new Response(stream, { status: 200, headers });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
