import { EngineError, requireSecret, type Env } from './env';

export function assertAdminAuthorized(request: Request, env: Env): void {
  const expected = requireSecret(env.ENGINE_ADMIN_TOKEN, 'ENGINE_ADMIN_TOKEN');
  const header = request.headers.get('Authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const provided = match?.[1]?.trim() ?? '';

  if (!provided || provided !== expected) {
    throw new EngineError(401, 'unauthorized', 'Valid Authorization: Bearer <ENGINE_ADMIN_TOKEN> is required.');
  }
}
