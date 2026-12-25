import { z } from 'zod';
import { getNeonAuth, getNeonAuthConfigError } from '@/lib/auth/neon-server';
import { mapNeonAuthError, normalizeEmail, normalizeOtp } from '@/lib/auth/neon-route-helpers';
import { prisma } from '@/lib/prisma';
import { issueMobileSession, mobileErrorResponse, resolveNeonAuthOrigin, sessionPayload } from '@/lib/mobile/session';
import { isRateLimited } from '@/lib/server/rate-limit';

const schema = z.object({
  email: z.string().trim().email().max(120),
  otp: z.string().trim().min(4).max(12),
});

export async function POST(request: Request) {
  if (await isRateLimited(request, 'admin-login', 8, 60_000)) {
    return Response.json({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  const auth = getNeonAuth();
  if (!auth) {
    return Response.json(
      { error: getNeonAuthConfigError() ?? 'Neon Auth is not configured.', errorCode: 'NEON_NOT_CONFIGURED' },
      { status: 503 },
    );
  }

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: 'Provide your email and code.', errorCode: 'INVALID_VERIFY_CODE_PAYLOAD' }, { status: 400 });
  }

  const email = normalizeEmail(parsed.data.email);
  try {
    const handler = auth.handler();
    const proxyHeaders = new Headers(request.headers);
    proxyHeaders.set('content-type', 'application/json');
    proxyHeaders.set('origin', resolveNeonAuthOrigin(request));
    const proxyRequest = new Request(new URL('/api/neon-auth/sign-in/email-otp', request.url), {
      method: 'POST',
      headers: proxyHeaders,
      body: JSON.stringify({ email, otp: normalizeOtp(parsed.data.otp) }),
    });
    const proxyResponse = await handler.POST(proxyRequest, {
      params: Promise.resolve({ path: ['sign-in', 'email-otp'] }),
    });
    const proxyPayload = await proxyResponse.json().catch(() => null);
    if (!proxyResponse.ok) {
      const mapped = mapNeonAuthError(proxyPayload, 'verify-code');
      return Response.json(mapped.body, { status: mapped.status });
    }

    const user = await prisma.user.findUnique({
      where: { email },
      include: { profile: true },
    });
    if (!user) {
      return Response.json({ error: 'Unable to find that account or code.', errorCode: 'ACCOUNT_NOT_FOUND' }, { status: 404 });
    }

    const issued = await issueMobileSession(user);
    return Response.json(sessionPayload(issued));
  } catch (error) {
    if (error && typeof error === 'object' && 'status' in error) {
      return mobileErrorResponse(error);
    }
    const mapped = mapNeonAuthError(error, 'verify-code');
    return Response.json(mapped.body, { status: mapped.status });
  }
}
