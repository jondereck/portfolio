import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import { hashToken, randomToken } from '@/lib/mobile/crypto';
import { resolvePublicOrigin } from '@/lib/mobile/session';
import { isRateLimited } from '@/lib/server/rate-limit';

const schema = z.object({
  state: z.string().trim().min(16).max(128),
  codeChallenge: z.string().trim().min(32).max(128),
});

export async function POST(request: Request) {
  if (await isRateLimited(request, 'admin-login', 8, 60_000)) {
    return Response.json({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: 'Invalid Google sign-in request.', errorCode: 'INVALID_GOOGLE_PAYLOAD' }, { status: 400 });
  }

  const ticket = randomToken(24);
  await prisma.mobileAuthAttempt.create({
    data: {
      ticketHash: hashToken(ticket),
      state: parsed.data.state,
      codeChallenge: parsed.data.codeChallenge,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    },
  });

  const origin = resolvePublicOrigin(request);
  const browserUrl = new URL('/mobile/google', origin);
  browserUrl.searchParams.set('ticket', ticket);
  return Response.json({ ticket, browserUrl: browserUrl.toString() });
}
