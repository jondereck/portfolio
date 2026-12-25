import { z } from 'zod';
import { getNeonAuth, getNeonAuthConfigError } from '@/lib/auth/neon-server';
import { mapNeonAuthError, normalizeEmail } from '@/lib/auth/neon-route-helpers';
import { resolveNeonAuthOrigin } from '@/lib/mobile/session';
import { prisma } from '@/lib/prisma';
import { isRateLimited } from '@/lib/server/rate-limit';

const schema = z.object({
  email: z.string().trim().email().max(120),
});

type NeonEmailRow = { email: string };

async function isRegisteredSignInEmail(email: string) {
  const localUser = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });
  if (localUser) return true;

  const neonUsers = await prisma.$queryRaw<NeonEmailRow[]>`
    SELECT email
    FROM neon_auth."user"
    WHERE lower(email) = ${email}
    LIMIT 1
  `;
  return neonUsers.length > 0;
}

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
    return Response.json({ error: 'Provide a valid email address.', errorCode: 'INVALID_SEND_CODE_PAYLOAD' }, { status: 400 });
  }

  const email = normalizeEmail(parsed.data.email);
  const genericSuccess = {
    ok: true,
    message: 'If this email is registered, a sign-in code has been sent.',
  };

  try {
    if (!(await isRegisteredSignInEmail(email))) {
      return Response.json(genericSuccess);
    }

    const handler = auth.handler();
    const proxyHeaders = new Headers(request.headers);
    proxyHeaders.set('content-type', 'application/json');
    proxyHeaders.set('origin', resolveNeonAuthOrigin(request));
    const proxyRequest = new Request(new URL('/api/neon-auth/email-otp/send-verification-otp', request.url), {
      method: 'POST',
      headers: proxyHeaders,
      body: JSON.stringify({ email, type: 'sign-in' }),
    });
    const proxyResponse = await handler.POST(proxyRequest, {
      params: Promise.resolve({ path: ['email-otp', 'send-verification-otp'] }),
    });
    const proxyPayload = await proxyResponse.json().catch(() => null);
    if (!proxyResponse.ok) {
      const mapped = mapNeonAuthError(proxyPayload, 'send-code');
      if (mapped.body.errorCode === 'ACCOUNT_NOT_FOUND' || mapped.status === 404) {
        return Response.json(genericSuccess);
      }
      return Response.json(mapped.body, { status: mapped.status });
    }

    return Response.json(genericSuccess);
  } catch (error) {
    const mapped = mapNeonAuthError(error, 'send-code');
    if (mapped.body.errorCode === 'ACCOUNT_NOT_FOUND' || mapped.status === 404) {
      return Response.json(genericSuccess);
    }
    return Response.json(mapped.body, { status: mapped.status });
  }
}
