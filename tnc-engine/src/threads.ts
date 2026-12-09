import { EngineError, requireSecret, type Env } from './env';

const THREADS_GRAPH_BASE = 'https://graph.threads.com/v1.0';

export interface ThreadsPublishResult {
  containerId: string;
  mediaId: string;
  userId: string;
  text: string;
  permalink: string | null;
}

interface ThreadsApiErrorBody {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
    fbtrace_id?: string;
  };
}

async function threadsRequest<T>(
  path: string,
  accessToken: string,
  init: RequestInit = {},
): Promise<T> {
  const url = new URL(`${THREADS_GRAPH_BASE}${path}`);
  const method = (init.method ?? 'GET').toUpperCase();

  let body = init.body;
  const headers = new Headers(init.headers);

  if (method === 'GET' || method === 'HEAD') {
    url.searchParams.set('access_token', accessToken);
  } else if (typeof body === 'string') {
    // Append token to form body without logging it.
    const params = new URLSearchParams(body);
    params.set('access_token', accessToken);
    body = params.toString();
    if (!headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/x-www-form-urlencoded');
    }
  } else {
    url.searchParams.set('access_token', accessToken);
  }

  const response = await fetch(url.toString(), {
    ...init,
    method,
    headers,
    body,
  });

  const rawText = await response.text();
  let payload: unknown = null;
  if (rawText) {
    try {
      payload = JSON.parse(rawText) as unknown;
    } catch {
      throw new EngineError(
        502,
        'threads_invalid_json',
        `Threads API returned non-JSON response (HTTP ${response.status}).`,
      );
    }
  }

  if (!response.ok) {
    const err = (payload as ThreadsApiErrorBody | null)?.error;
    const detail = err?.message ?? (rawText.slice(0, 500) || `HTTP ${response.status}`);
    throw new EngineError(502, 'threads_api_error', `Threads API error: ${detail}`);
  }

  return payload as T;
}

export async function resolveThreadsUserId(env: Env, accessToken: string): Promise<string> {
  const configured = env.THREADS_USER_ID?.trim();
  if (configured) return configured;

  const me = await threadsRequest<{ id?: string }>('/me?fields=id', accessToken);
  if (!me.id) {
    throw new EngineError(502, 'threads_user_missing', 'Threads /me did not return a user id.');
  }
  return me.id;
}

export async function publishTextPost(env: Env, text: string): Promise<ThreadsPublishResult> {
  const accessToken = requireSecret(env.THREADS_ACCESS_TOKEN, 'THREADS_ACCESS_TOKEN');
  const cleaned = text.trim();
  if (!cleaned) {
    throw new EngineError(400, 'invalid_text', 'Post text is required.');
  }
  if ([...cleaned].length > 500) {
    throw new EngineError(400, 'text_too_long', 'Threads text posts are limited to 500 characters.');
  }

  const userId = await resolveThreadsUserId(env, accessToken);

  const container = await threadsRequest<{ id?: string }>(
    `/${encodeURIComponent(userId)}/threads`,
    accessToken,
    {
      method: 'POST',
      body: new URLSearchParams({
        media_type: 'TEXT',
        text: cleaned,
      }).toString(),
    },
  );

  if (!container.id) {
    throw new EngineError(502, 'threads_container_missing', 'Threads did not return a container id.');
  }

  const published = await threadsRequest<{ id?: string }>(
    `/${encodeURIComponent(userId)}/threads_publish`,
    accessToken,
    {
      method: 'POST',
      body: new URLSearchParams({
        creation_id: container.id,
      }).toString(),
    },
  );

  if (!published.id) {
    throw new EngineError(502, 'threads_publish_missing', 'Threads did not return a published media id.');
  }

  const permalink = await resolveThreadsPermalink(accessToken, published.id);

  return {
    containerId: container.id,
    mediaId: published.id,
    userId,
    text: cleaned,
    permalink,
  };
}

/** Official permalink via Graph API — never invent URLs from mediaId alone. */
export async function resolveThreadsPermalink(
  accessToken: string,
  mediaId: string,
): Promise<string | null> {
  try {
    const media = await threadsRequest<{ permalink?: string; shortcode?: string }>(
      `/${encodeURIComponent(mediaId)}?fields=permalink,shortcode`,
      accessToken,
    );
    if (media.permalink) return media.permalink;
    if (media.shortcode) return `https://www.threads.net/@twtnc/post/${media.shortcode}`;
    return null;
  } catch {
    return null;
  }
}

export async function deleteThreadsMedia(
  env: Env,
  mediaId: string,
): Promise<{ deleted: boolean; mediaId: string; raw: unknown }> {
  const accessToken = requireSecret(env.THREADS_ACCESS_TOKEN, 'THREADS_ACCESS_TOKEN');
  const id = mediaId.trim();
  if (!id) {
    throw new EngineError(400, 'invalid_media_id', 'Threads media id is required.');
  }

  try {
    const raw = await threadsRequest<unknown>(`/${encodeURIComponent(id)}`, accessToken, {
      method: 'DELETE',
    });
    return { deleted: true, mediaId: id, raw };
  } catch (error) {
    if (error instanceof EngineError) {
      throw new EngineError(
        error.status,
        error.code === 'threads_api_error' ? 'threads_delete_failed' : error.code,
        error.message,
      );
    }
    throw error;
  }
}
