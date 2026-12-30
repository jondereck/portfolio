import { NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/prisma';
import {
  GOOGLE_DRIVE_LINK_COOKIE,
  GOOGLE_DRIVE_LINK_RETURN_COOKIE,
  isGoogleDriveOAuthConfigured,
} from '@/lib/auth/google-drive';
import { getAdminSettings } from '@/lib/server/admin-settings';
import { isRateLimited } from '@/lib/server/rate-limit';
import { hashToken } from '@/lib/mobile/crypto';

const schema = z.object({
  ticket: z.string().trim().min(16).max(200),
});

export async function POST(request: Request) {
  if (await isRateLimited(request, 'admin-login', 12, 60_000)) {
    return NextResponse.json(
      { error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' },
      { status: 429, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid Google Drive connect ticket.', errorCode: 'INVALID_TICKET' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const settings = await getAdminSettings();
  if (!settings.integrations.googleDriveImportEnabled || !isGoogleDriveOAuthConfigured()) {
    return NextResponse.json(
      { error: 'Google Drive integration is unavailable.', errorCode: 'DRIVE_UNAVAILABLE' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const ticketHash = hashToken(parsed.data.ticket);
  const now = new Date();
  const attempt = await prisma.mobileAuthAttempt.findUnique({
    where: { ticketHash },
  });

  if (
    !attempt ||
    attempt.state !== 'gdrive_connect' ||
    attempt.consumedAt !== null ||
    attempt.expiresAt <= now ||
    !attempt.userId
  ) {
    return NextResponse.json(
      { error: 'This Google Drive link ticket expired. Please try again from Velora.', errorCode: 'TICKET_EXPIRED' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const claimed = await prisma.mobileAuthAttempt.updateMany({
    where: {
      id: attempt.id,
      consumedAt: null,
      expiresAt: { gt: now },
    },
    data: {
      consumedAt: now,
    },
  });

  if (claimed.count !== 1) {
    return NextResponse.json(
      { error: 'This Google Drive link ticket has already been used.', errorCode: 'TICKET_CONSUMED' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const user = await prisma.user.findUnique({
    where: { id: attempt.userId },
    select: { id: true, isActive: true },
  });
  if (!user?.isActive) {
    return NextResponse.json(
      { error: 'Account is inactive.', errorCode: 'FORBIDDEN' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const response = NextResponse.json(
    { ok: true },
    { headers: { 'Cache-Control': 'no-store' } },
  );
  const cookieOpts = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    maxAge: 60 * 10,
    path: '/',
  };
  response.cookies.set({
    name: GOOGLE_DRIVE_LINK_COOKIE,
    value: user.id,
    ...cookieOpts,
  });
  response.cookies.set({
    name: GOOGLE_DRIVE_LINK_RETURN_COOKIE,
    value: 'mobile',
    ...cookieOpts,
  });

  return response;
}
