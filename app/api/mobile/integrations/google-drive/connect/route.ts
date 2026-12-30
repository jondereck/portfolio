import { prisma } from '@/lib/prisma';
import {
  getGoogleDriveConnectionStatusForUser,
  isGoogleDriveOAuthConfigured,
} from '@/lib/auth/google-drive';
import { getAdminSettings } from '@/lib/server/admin-settings';
import { isRateLimited } from '@/lib/server/rate-limit';
import { hashToken, randomToken } from '@/lib/mobile/crypto';
import { noStoreJson } from '@/lib/mobile/google-drive-errors';
import { mobileErrorResponse, requireMobileActor, resolvePublicOrigin } from '@/lib/mobile/session';

export async function GET(request: Request) {
  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return noStoreJson({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const [settings, connection] = await Promise.all([
      getAdminSettings(),
      getGoogleDriveConnectionStatusForUser(actor.user.id),
    ]);

    return noStoreJson({
      featureEnabled: settings.integrations.googleDriveImportEnabled,
      oauthConfigured: isGoogleDriveOAuthConfigured(),
      connected: connection.connected,
      hasWriteScope: connection.hasWriteScope,
      hasRefreshToken: connection.hasRefreshToken,
      expiresAt: connection.expiresAt,
    });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}

export async function POST(request: Request) {
  if (await isRateLimited(request, 'admin-login', 12, 60_000)) {
    return noStoreJson({ error: 'Too many requests. Try again later.', errorCode: 'RATE_LIMITED' }, { status: 429 });
  }

  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return noStoreJson({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const settings = await getAdminSettings();
    if (!settings.integrations.googleDriveImportEnabled) {
      return noStoreJson({ error: 'Google Drive imports are disabled.', errorCode: 'DRIVE_DISABLED' }, { status: 403 });
    }
    if (!isGoogleDriveOAuthConfigured()) {
      return noStoreJson({ error: 'Google Drive OAuth is not configured.', errorCode: 'DRIVE_NOT_CONFIGURED' }, { status: 503 });
    }

    const ticket = randomToken(24);
    await prisma.mobileAuthAttempt.create({
      data: {
        ticketHash: hashToken(ticket),
        state: 'gdrive_connect',
        codeChallenge: 'gdrive_connect',
        userId: actor.user.id,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      },
    });

    const origin = resolvePublicOrigin(request);
    const browserUrl = new URL('/mobile/google-drive', origin);
    browserUrl.searchParams.set('ticket', ticket);

    return noStoreJson({ browserUrl: browserUrl.toString() });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
