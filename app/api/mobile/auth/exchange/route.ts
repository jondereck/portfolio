import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { hashToken, pkceChallengeS256, safeEqual } from '@/lib/mobile/crypto';
import { issueMobileSession, mobileErrorResponse, sessionPayload } from '@/lib/mobile/session';
import { isRateLimited } from '@/lib/server/rate-limit';

const schema = z.object({
  code: z.string().trim().min(16).max(128),
  state: z.string().trim().min(16).max(128),
  verifier: z.string().trim().min(32).max(128),
});

export async function POST(request: Request) {
  if (await isRateLimited(request, 'admin-login', 15, 60_000)) {
    return Response.json({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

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

    // Atomically mark attempt consumed BEFORE issuing session to prevent concurrent double-redemption
    const claimed = await prisma.mobileAuthAttempt.updateMany({
      where: {
        id: attempt.id,
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: { consumedAt: new Date() },
    });
    if (claimed.count !== 1) {
      return Response.json({ error: 'That sign-in expired. Try again.', errorCode: 'EXPIRED_CODE' }, { status: 400 });
    }

    const user = await prisma.user.findUnique({
      where: { id: attempt.userId },
      include: { profile: true },
    });
    if (!user) {
      return Response.json({ error: 'Unable to finish Google sign-in.', errorCode: 'ACCOUNT_NOT_FOUND' }, { status: 404 });
    }

    const issued = await issueMobileSession(user);
    return Response.json(sessionPayload(issued));
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
