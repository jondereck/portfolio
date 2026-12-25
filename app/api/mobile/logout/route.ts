import { prisma } from '@/lib/prisma';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

export async function POST(request: Request) {
  try {
    const actor = await requireMobileActor(request);
    await prisma.mobileGallerySession.update({
      where: { id: actor.sessionId },
      data: { revokedAt: new Date() },
    });
    return Response.json({ ok: true });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
