import { getAdminSettings } from '@/lib/server/admin-settings';
import {
  cancelUnclothyQueueTask,
  getUnclothyQueueTaskForUser,
  processUnclothyQueueOnce,
  retryUnclothyQueueTask,
} from '@/lib/server/unclothy-queue';
import { mobileErrorResponse, requireMobileActor } from '@/lib/mobile/session';

type RouteContext = { params: Promise<{ taskId: string }> };

export async function GET(request: Request, context: RouteContext) {
  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return Response.json({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const settings = await getAdminSettings();
    if (!settings.integrations.unclothyEnabled) {
      return Response.json({ error: 'Unclothy integration is disabled.', errorCode: 'UNCLOTHY_DISABLED' }, { status: 403 });
    }

    const { taskId } = await context.params;
    const task = await getUnclothyQueueTaskForUser(taskId, actor.user.id);
    if (!task) {
      return Response.json({ error: 'Task not found.', errorCode: 'NOT_FOUND' }, { status: 404 });
    }

    return Response.json({ task });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const actor = await requireMobileActor(request);
    if (!actor.permissions.createUpdate) {
      return Response.json({ error: 'Forbidden', errorCode: 'FORBIDDEN' }, { status: 403 });
    }

    const settings = await getAdminSettings();
    if (!settings.integrations.unclothyEnabled) {
      return Response.json({ error: 'Unclothy integration is disabled.', errorCode: 'UNCLOTHY_DISABLED' }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const action = typeof body?.action === 'string' ? body.action : '';
    const { taskId } = await context.params;

    if (action === 'cancel') {
      const task = await cancelUnclothyQueueTask(taskId, actor.user.id);
      if (!task) {
        return Response.json({ error: 'Task not found.', errorCode: 'NOT_FOUND' }, { status: 404 });
      }
      return Response.json({ task });
    }

    if (action === 'retry') {
      const task = await retryUnclothyQueueTask(taskId, actor.user.id);
      if (!task) {
        return Response.json({ error: 'Failed task not found.', errorCode: 'NOT_FOUND' }, { status: 404 });
      }
      await processUnclothyQueueOnce().catch(() => undefined);
      return Response.json({ task });
    }

    return Response.json({ error: 'Unsupported task action.', errorCode: 'INVALID_ACTION' }, { status: 400 });
  } catch (error) {
    return mobileErrorResponse(error);
  }
}
