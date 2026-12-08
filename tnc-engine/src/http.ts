import { EngineError } from './env';

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof EngineError) {
    return json(
      {
        ok: false,
        error: {
          code: error.code,
          message: error.message,
        },
      },
      error.status,
    );
  }

  const message = error instanceof Error ? error.message : 'Unexpected worker error.';
  return json(
    {
      ok: false,
      error: {
        code: 'internal_error',
        message,
      },
    },
    500,
  );
}

export async function readJsonBody<T>(request: Request): Promise<T> {
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    throw new EngineError(415, 'unsupported_media_type', 'Content-Type must be application/json.');
  }

  try {
    return (await request.json()) as T;
  } catch {
    throw new EngineError(400, 'invalid_json', 'Request body must be valid JSON.');
  }
}
