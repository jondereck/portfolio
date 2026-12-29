import { prisma } from '@/lib/prisma';
import { canAccessAdminModuleAction } from '@/lib/auth/module-access';
import { ADMIN_ROLES, hasRequiredRole } from '@/lib/auth/roles';
import { getAdminSettings } from '@/lib/server/admin-settings';
import { toErrorResponse } from '@/lib/server/api-responses';
import { hashToken, randomToken } from '@/lib/mobile/crypto';
import type { Profile, User } from '@prisma/client';

const ACTOR_CACHE_TTL_MS = 20_000;
const LAST_USED_UPDATE_INTERVAL_MS = 5 * 60_000;
const MOBILE_SESSION_TTL_DAYS = 7;
const MOBILE_SESSION_TTL_MS = MOBILE_SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;
const actorCache = new Map<string, { actor: MobileActor; cachedAt: number }>();

export function evictMobileActorCache(tokenHash: string) {
  actorCache.delete(tokenHash);
}

export type MobileActor = {
  user: User;
  profile: Profile;
  sessionId: string;
  permissions: {
    view: boolean;
    createUpdate: boolean;
    delete: boolean;
  };
  expiresAt: Date;
};

function localUserState(user: { isActive: boolean; emailVerified: Date | null; role: string }) {
  if (user.role === 'super_admin') return user.isActive ? 'active' : 'suspended';
  if (!user.emailVerified) return 'pending';
  return user.isActive ? 'active' : 'suspended';
}

export async function assertGalleryEligible(user: User & { profile: Profile | null }) {
  const state = localUserState(user);
  if (state === 'pending') {
    throw Object.assign(new Error('This account is still pending approval.'), { status: 403, code: 'PENDING' });
  }
  if (state !== 'active') {
    throw Object.assign(new Error('This account is suspended.'), { status: 403, code: 'SUSPENDED' });
  }
  if (!hasRequiredRole(user.role, ADMIN_ROLES)) {
    throw Object.assign(new Error('Gallery access is required.'), { status: 403, code: 'FORBIDDEN' });
  }
  if (!(await canAccessAdminModuleAction(user.role, 'gallery', 'view'))) {
    throw Object.assign(new Error('Gallery access is required.'), { status: 403, code: 'FORBIDDEN' });
  }
  if (!user.profile) {
    throw Object.assign(new Error('No gallery profile is linked to this account.'), { status: 403, code: 'NO_PROFILE' });
  }
  return user.profile;
}

export async function issueMobileSession(user: User & { profile: Profile | null }) {
  const profile = await assertGalleryEligible(user);
  const settings = await getAdminSettings();
  const token = randomToken();
  // Fixed 7-day mobile session: requires fresh OTP/Google re-verification every 7 days
  // while keeping Web Admin's shorter sessionTtlHours separate.
  const expiresAt = new Date(Date.now() + MOBILE_SESSION_TTL_MS);
  await prisma.mobileGallerySession.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(token),
      profileId: profile.id,
      sessionVersion: settings.security.sessionVersion,
      expiresAt,
    },
  });

  return {
    token,
    expiresAt,
    user,
    profile,
    permissions: {
      view: true,
      createUpdate: await canAccessAdminModuleAction(user.role, 'gallery', 'createUpdate'),
      delete: await canAccessAdminModuleAction(user.role, 'gallery', 'delete'),
    },
  };
}

function getAllowedPublicHosts(requestUrl: URL): Set<string> {
  const hosts = new Set<string>([requestUrl.host.toLowerCase()]);
  const candidates = [
    process.env.MOBILE_AUTH_ORIGIN,
    process.env.NEXT_PUBLIC_SITE_URL,
    process.env.RENDER_EXTERNAL_URL,
  ];
  for (const raw of candidates) {
    if (!raw?.trim()) continue;
    try {
      hosts.add(new URL(raw.trim()).host.toLowerCase());
    } catch {
      // ignore malformed env
    }
  }
  const renderHost = process.env.RENDER_EXTERNAL_HOSTNAME?.trim().toLowerCase();
  if (renderHost) hosts.add(renderHost);
  return hosts;
}

export function resolvePublicOrigin(request: Request) {
  const configured = process.env.MOBILE_AUTH_ORIGIN?.trim();
  if (configured) return configured.replace(/\/+$/, '');

  const reqUrl = new URL(request.url);
  const allowedHosts = getAllowedPublicHosts(reqUrl);
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim().toLowerCase();
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https';
  if (
    forwardedHost &&
    (forwardedProto === 'https' || forwardedProto === 'http') &&
    allowedHosts.has(forwardedHost)
  ) {
    return `${forwardedProto}://${forwardedHost}`;
  }

  return reqUrl.origin;
}

export function resolveNeonAuthOrigin(request: Request) {
  const configured = process.env.MOBILE_AUTH_ORIGIN?.trim();
  if (configured) return configured.replace(/\/+$/, '');

  const headerOrigin = request.headers.get('origin')?.trim();
  if (headerOrigin && headerOrigin !== 'null') return headerOrigin;

  const publicOrigin = resolvePublicOrigin(request);
  const url = new URL(publicOrigin);
  if (url.hostname === '127.0.0.1') {
    return `${url.protocol}//localhost${url.port ? `:${url.port}` : ''}`;
  }
  return url.origin;
}

export function readBearerToken(request: Request) {
  const header = request.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

export async function requireMobileActor(request: Request): Promise<MobileActor> {
  const token = readBearerToken(request);
  if (!token) {
    throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHENTICATED' });
  }

  const tokenHash = hashToken(token);
  const now = Date.now();
  const cached = actorCache.get(tokenHash);
  if (cached && now - cached.cachedAt < ACTOR_CACHE_TTL_MS && cached.actor.expiresAt.getTime() > now) {
    return cached.actor;
  }

  const session = await prisma.mobileGallerySession.findUnique({
    where: { tokenHash },
    include: { user: { include: { profile: true } } },
  });

  if (!session || session.revokedAt || session.expiresAt.getTime() <= now) {
    actorCache.delete(tokenHash);
    throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHENTICATED' });
  }

  const settings = await getAdminSettings();
  if (session.sessionVersion !== settings.security.sessionVersion) {
    actorCache.delete(tokenHash);
    throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'SESSION_REVOKED' });
  }

  const profile = await assertGalleryEligible(session.user);
  if (profile.id !== session.profileId) {
    actorCache.delete(tokenHash);
    throw Object.assign(new Error('Forbidden'), { status: 403, code: 'FORBIDDEN' });
  }

  // Throttle lastUsedAt write to once every 5 minutes to avoid DB row-lock contention on burst media loads
  const lastUsedMs = session.lastUsedAt ? session.lastUsedAt.getTime() : 0;
  if (now - lastUsedMs >= LAST_USED_UPDATE_INTERVAL_MS) {
    void prisma.mobileGallerySession
      .update({
        where: { id: session.id },
        data: { lastUsedAt: new Date(now) },
      })
      .catch(() => undefined);
  }

  const actor: MobileActor = {
    user: session.user,
    profile,
    sessionId: session.id,
    permissions: {
      view: true,
      createUpdate: await canAccessAdminModuleAction(session.user.role, 'gallery', 'createUpdate'),
      delete: await canAccessAdminModuleAction(session.user.role, 'gallery', 'delete'),
    },
    expiresAt: session.expiresAt,
  };

  if (actorCache.size > 200) {
    const oldestKey = actorCache.keys().next().value;
    if (oldestKey) actorCache.delete(oldestKey);
  }
  actorCache.set(tokenHash, { actor, cachedAt: now });

  return actor;
}

export function mobileErrorResponse(error: unknown) {
  if (typeof error === 'object' && error && 'status' in error && 'code' in error) {
    const status = Number((error as { status: number }).status);
    const code = String((error as { code: string }).code);
    const message = error instanceof Error ? error.message : 'Unable to complete that request.';
    return Response.json({ error: message, errorCode: code }, { status: Number.isFinite(status) ? status : 500 });
  }
  return toErrorResponse(error, 'Unable to complete that request.');
}

export function sessionPayload(result: Awaited<ReturnType<typeof issueMobileSession>>) {
  return {
    token: result.token,
    expiresAt: result.expiresAt.toISOString(),
    user: {
      id: result.user.id,
      email: result.user.email,
      name: result.user.name,
      role: result.user.role,
    },
    profile: {
      id: result.profile.id,
      slug: result.profile.slug,
      displayName: result.profile.displayName,
    },
    permissions: result.permissions,
  };
}
