import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { hashToken, pkceChallengeS256, safeEqual } from '@/lib/mobile/crypto';
import { issueMobileSession, mobileErrorResponse, sessionPayload } from '@/lib/mobile/session';

const schema = z.object({
  code: z.string().trim().min(16).max(128),
  state: z.string().trim().min(16).max(128),
  verifier: z.string().trim().min(32).max(128),
});

export async function POST(request: Request) {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: 'Invalid sign-in code.', errorCode: 'INVALID_EXCHANGE' }, { status: 400 });
  }

  try {
    const attempt = await prisma.mobileAuthAttempt.findUnique({
      where: { codeHash: hashToken(parsed.data.code) },
    });
    if (!attempt || attempt.consumedAt || attempt.expiresAt.getTime() <= Date.now() || !attempt.userId) {
      return Response.json({ error: 'That sign-in expired. Try again.', errorCode: 'EXPIRED_CODE' }, { status: 400 });
    }
    if (!safeEqual(attempt.state, parsed.data.state)) {
      return Response.json({ error: 'That sign-in expired. Try again.', errorCode: 'INVALID_STATE' }, { status: 400 });
    }
    if (!safeEqual(attempt.codeChallenge, pkceChallengeS256(parsed.data.verifier))) {
      return Response.json({ error: 'That sign-in expired. Try again.', errorCode: 'INVALID_PKCE' }, { status: 400 });
    }

    const user = await prisma.user.findUnique({
      where: { id: attempt.userId },
      include: { profile: true },
    });
    if (!user) {
      return Response.json({ error: 'Unable to finish Google sign-in.', errorCode: 'ACCOUNT_NOT_FOUND' }, { status: 404 });
    }

    const issued = await issueMobileSession(user);
    await prisma.mobileAuthAttempt.update({
      where: { id: attempt.id },
      data: { consumedAt: new Date() },
    });
    return Response.json(sessionPayload(issued));
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
