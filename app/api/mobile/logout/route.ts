import { prisma } from '@/lib/prisma';
import { hashToken } from '@/lib/mobile/crypto';
import {
  evictMobileActorCache,
  mobileErrorResponse,
  readBearerToken,
  requireMobileActor,
} from '@/lib/mobile/session';

export async function POST(request: Request) {
  try {
    const actor = await requireMobileActor(request);
    const token = readBearerToken(request);
    if (token) evictMobileActorCache(hashToken(token));
    await prisma.mobileGallerySession.update({
      where: { id: actor.sessionId },
      data: { revokedAt: new Date() },
    });
    return Response.json({ ok: true });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
