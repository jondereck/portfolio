import { NextResponse } from 'next/server';
import { syncNeonSessionToLocalUser } from '@/lib/auth/neon-sync';
import { hasValidAdminSession } from '@/lib/server/admin-session';
import { isRateLimited } from '@/lib/server/rate-limit';
import { prisma } from '@/lib/prisma';
import { hashToken, randomToken } from '@/lib/mobile/crypto';
import { assertGalleryEligible, resolvePublicOrigin } from '@/lib/mobile/session';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const publicOrigin = resolvePublicOrigin(request);
  const ticket = url.searchParams.get('ticket')?.trim() || '';
  const fail = (message: string) => {
    const target = new URL('/mobile/callback', publicOrigin);
    target.searchParams.set('error', message);
    return NextResponse.redirect(target);
  };

  if (await isRateLimited(request, 'admin-login', 20, 60_000)) {
    return fail('rate-limited');
  }

  if (!ticket) return fail('missing-ticket');

  try {
    const attempt = await prisma.mobileAuthAttempt.findUnique({
      where: { ticketHash: hashToken(ticket) },
    });
    if (!attempt || attempt.consumedAt || attempt.expiresAt.getTime() <= Date.now()) {
      return fail('expired');
    }

    const neonUser = await syncNeonSessionToLocalUser();
    if (!neonUser?.user || neonUser.state !== 'active' || !(await hasValidAdminSession(request))) {
      return fail(neonUser?.state || 'unauthenticated');
    }

    await assertGalleryEligible({ ...neonUser.user, profile: neonUser.profile });
    const code = randomToken(24);
    await prisma.mobileAuthAttempt.update({
      where: { id: attempt.id },
      data: {
        userId: neonUser.user.id,
        codeHash: hashToken(code),
      },
    });

    const callback = new URL('/mobile/callback', publicOrigin);
    callback.searchParams.set('code', code);
    callback.searchParams.set('state', attempt.state);
    return NextResponse.redirect(callback);
  } catch {
    return fail('complete-failed');
  }
}
