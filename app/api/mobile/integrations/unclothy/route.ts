import { isSuperAdmin } from '@/lib/auth/roles';
import { getAdminSettings } from '@/lib/server/admin-settings';
import {
  getUnclothyCredits,
  getUnclothyTaskSettings,
  isUnclothyConfigured,
} from '@/lib/server/unclothy';
import {
  getUnclothyUsageSummaryForUser,
  normalizeUnclothyGlobalConcurrentLimit,
} from '@/lib/server/unclothy-limits';
import {
  getUnclothyOptionsForUiKey,
  unclothyDefaultUiSettings,
  unclothyUiSettingKeys,
} from '@/lib/unclothy-settings';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

function buildUiOptions(settingsEnums: Record<string, unknown>) {
  const uiOptions: Record<string, string[]> = {};
  for (const key of unclothyUiSettingKeys) {
    uiOptions[key] = getUnclothyOptionsForUiKey(key, settingsEnums);
  }
  return uiOptions;
}

export async function GET(request: Request) {
  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return Response.json({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const settings = await getAdminSettings();
    const enabled = settings.integrations.unclothyEnabled === true;
    const configured = isUnclothyConfigured();
    const canViewProviderCredits = isSuperAdmin(actor.user.role);
    const quota = {
      ...(await getUnclothyUsageSummaryForUser(actor.user)),
      globalConcurrentGenerationLimit: normalizeUnclothyGlobalConcurrentLimit(
        settings.integrations.unclothyGlobalConcurrentGenerationLimit,
      ),
    };

    if (!enabled || !configured) {
      return Response.json({
        enabled,
        configured,
        credits: null,
        canViewProviderCredits,
        quota,
        settingsEnums: {},
        warnings: [],
      });
    }

    const warnings: string[] = [];
    let credits: number | null = null;
    let settingsEnums: Record<string, unknown> = {};

    const [creditsResult, settingsResult] = await Promise.allSettled([
      canViewProviderCredits ? getUnclothyCredits() : Promise.resolve(null),
      getUnclothyTaskSettings(),
    ]);

    if (canViewProviderCredits) {
      if (creditsResult.status === 'fulfilled') {
        credits = creditsResult.value;
      } else {
        const msg =
          creditsResult.reason instanceof Error
            ? creditsResult.reason.message
            : 'Unable to load Unclothy credits.';
        console.warn('[mobile-unclothy] credits error:', msg);
        warnings.push(`Credits: ${msg}`);
      }
    }

    if (settingsResult.status === 'fulfilled') {
      settingsEnums =
        settingsResult.value && typeof settingsResult.value === 'object' ? settingsResult.value : {};
    } else {
      const msg =
        settingsResult.reason instanceof Error
          ? settingsResult.reason.message
          : 'Unable to load Unclothy settings options.';
      console.warn('[mobile-unclothy] settings error:', msg);
      warnings.push(`Settings: ${msg}`);
    }

    return Response.json({
      enabled,
      configured,
      credits,
      canViewProviderCredits,
      quota,
      settingsEnums,
      uiOptions: buildUiOptions(settingsEnums),
      defaults: unclothyDefaultUiSettings,
      warnings,
    });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
