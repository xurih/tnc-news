import { EngineError } from './env';

export function json(data: unknown, status = 200, init: HeadersInit = {}): Response {
  const headers = new Headers(init);
  headers.set('content-type', 'application/json; charset=utf-8');
  headers.set('cache-control', 'no-store');
  return new Response(JSON.stringify(data, null, 2), { status, headers });
}

export function html(body: string, status = 200, init: HeadersInit = {}): Response {
  const headers = new Headers(init);
  headers.set('content-type', 'text/html; charset=utf-8');
  return new Response(body, { status, headers });
}

export function xml(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      'cache-control': 'public, max-age=300',
    },
  });
}

export function withCors(response: Response, request: Request): Response {
  const origin = request.headers.get('Origin') || '*';
  const headers = new Headers(response.headers);
  headers.set('access-control-allow-origin', origin === 'null' ? '*' : origin);
  headers.set('access-control-allow-methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
  headers.set('access-control-allow-headers', 'Authorization, Content-Type');
  headers.set('vary', 'Origin');
  return new Response(response.body, { status: response.status, headers });
}

export function optionsCors(request: Request): Response {
  return withCors(new Response(null, { status: 204 }), request);
}

export function errorResponse(error: unknown): Response {
  if (error instanceof EngineError) {
    return json(
      {
        ok: false,
        error: { code: error.code, message: error.message },
      },
      error.status,
    );
  }
  const message = error instanceof Error ? error.message : 'Unexpected worker error.';
  return json({ ok: false, error: { code: 'internal_error', message } }, 500);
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

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}
