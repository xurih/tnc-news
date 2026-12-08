import { assertAdminAuthorized } from './auth';
import { EngineError, type Env } from './env';
import { errorResponse, json, readJsonBody } from './http';
import { publishTextPost } from './threads';

const TEST_POST_TEXT =
  'TNC Engine Threads API connectivity test — posted by tnc-engine Worker (real API, not a mock).';

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    try {
      const url = new URL(request.url);
      const path = url.pathname.replace(/\/+$/, '') || '/';

      if (request.method === 'GET' && path === '/health') {
        return json({
          ok: true,
          service: 'tnc-engine',
          scheduledPublishEnabled: false,
          threadsTokenConfigured: Boolean(env.THREADS_ACCESS_TOKEN?.trim()),
          adminTokenConfigured: Boolean(env.ENGINE_ADMIN_TOKEN?.trim()),
        });
      }

      if (request.method === 'POST' && path === '/v1/threads/test') {
        assertAdminAuthorized(request, env);
        const result = await publishTextPost(env, TEST_POST_TEXT);
        return json({
          ok: true,
          mode: 'live',
          mocked: false,
          result,
        });
      }

      if (request.method === 'POST' && path === '/v1/threads/publish') {
        assertAdminAuthorized(request, env);
        const body = await readJsonBody<{ text?: string }>(request);
        if (typeof body.text !== 'string') {
          throw new EngineError(400, 'invalid_text', 'JSON body must include string field "text".');
        }
        const result = await publishTextPost(env, body.text);
        return json({
          ok: true,
          mode: 'live',
          mocked: false,
          result,
        });
      }

      return json(
        {
          ok: false,
          error: {
            code: 'not_found',
            message: `No route for ${request.method} ${path}`,
          },
        },
        404,
      );
    } catch (error) {
      return errorResponse(error);
    }
  },

  async scheduled(controller: ScheduledController, _env: Env, _ctx: ExecutionContext): Promise<void> {
    // Cron Triggers are supported, but scheduled publishing stays off for the initial rollout.
    console.log(
      JSON.stringify({
        event: 'scheduled_noop',
        cron: controller.cron,
        reason: 'scheduled publishing is not enabled yet',
      }),
    );
  },
} satisfies ExportedHandler<Env>;
