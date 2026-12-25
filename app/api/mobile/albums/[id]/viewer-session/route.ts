import { prisma } from '@/lib/prisma';
import {
  viewerSessionUpsertSchema,
  type ViewerMode,
  type ViewerSession,
} from '@/lib/gallery/viewer-session';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';
import { isRateLimited } from '@/lib/server/rate-limit';

type RouteContext = { params: Promise<{ id: string }> };

const parseId = (value: string) => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

function serializeSession(row: {
  photoIndex: number;
  viewerMode: string;
  delayMs: number;
  isPlaying: boolean;
  splitLeftIndex: number | null;
  splitRightIndex: number | null;
  updatedAt: Date;
}): ViewerSession {
  return {
    photoIndex: row.photoIndex,
    viewerMode: row.viewerMode as ViewerMode,
    delayMs: row.delayMs,
    isPlaying: row.isPlaying,
    splitLeftIndex: row.splitLeftIndex,
    splitRightIndex: row.splitRightIndex,
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function resolveMobileAlbum(request: Request, idParam: string) {
  const actor = await requireMobileActor(request);
  const albumId = parseId(idParam);
  if (!albumId) {
    throw Object.assign(new Error('Invalid album id'), { status: 400, code: 'INVALID_ID' });
  }
  const album = await prisma.album.findFirst({
    where: { id: albumId, profileId: actor.profile.id },
    select: { id: true },
  });
  if (!album) {
    throw Object.assign(new Error('Not found'), { status: 404, code: 'NOT_FOUND' });
  }
  return { actor, albumId: album.id };
}

export async function GET(request: Request, context: RouteContext) {
  try {
    const { actor, albumId } = await resolveMobileAlbum(request, (await context.params).id);
    const row = await prisma.galleryViewerSession.findUnique({
      where: { userId_albumId: { userId: actor.user.id, albumId } },
    });
    return Response.json({
      userId: actor.user.id,
      session: row ? serializeSession(row) : null,
    });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}

export async function PUT(request: Request, context: RouteContext) {
  if (await isRateLimited(request, 'gallery-viewer-session', 240, 60_000)) {
    return Response.json({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const { actor, albumId } = await resolveMobileAlbum(request, (await context.params).id);
    const body = await request.json().catch(() => ({}));
    const data = viewerSessionUpsertSchema.parse(body);

    const row = await prisma.galleryViewerSession.upsert({
      where: { userId_albumId: { userId: actor.user.id, albumId } },
      create: {
        userId: actor.user.id,
        albumId,
        ...data,
      },
      update: data,
    });

    return Response.json({
      userId: actor.user.id,
      session: serializeSession(row),
    });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  if (await isRateLimited(request, 'gallery-viewer-session', 240, 60_000)) {
    return Response.json({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const { actor, albumId } = await resolveMobileAlbum(request, (await context.params).id);
    await prisma.galleryViewerSession.deleteMany({
      where: { userId: actor.user.id, albumId },
    });
    return Response.json({ success: true });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
