import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

export async function GET(request: Request) {
  try {
    const actor = await requireMobileActor(request);
    return Response.json({
      user: {
        id: actor.user.id,
        email: actor.user.email,
        name: actor.user.name,
        role: actor.user.role,
      },
      profile: {
        id: actor.profile.id,
        slug: actor.profile.slug,
        displayName: actor.profile.displayName,
      },
      permissions: actor.permissions,
      expiresAt: actor.expiresAt.toISOString(),
    });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
