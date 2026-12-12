import { EngineError, requireSecret, type Env } from './env';

const FACEBOOK_GRAPH_BASE = 'https://graph.facebook.com/v21.0';

export interface FacebookPublishResult {
  postId: string;
  pageId: string;
  text: string;
  permalink: string | null;
}

export interface FacebookAuthStatus {
  configured: boolean;
  pageIdConfigured: boolean;
  tokenConfigured: boolean;
  ok: boolean;
  pageId: string | null;
  pageName: string | null;
  error: string | null;
}

interface FacebookApiErrorBody {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
    fbtrace_id?: string;
  };
}

async function facebookRequest<T>(
  path: string,
  accessToken: string,
  init: RequestInit = {},
): Promise<T> {
  const url = new URL(`${FACEBOOK_GRAPH_BASE}${path}`);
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
        'facebook_invalid_json',
        `Facebook API returned non-JSON response (HTTP ${response.status}).`,
      );
    }
  }

  if (!response.ok) {
    const err = (payload as FacebookApiErrorBody | null)?.error;
    const detail = err?.message ?? (rawText.slice(0, 500) || `HTTP ${response.status}`);
    throw new EngineError(502, 'facebook_api_error', `Facebook API error: ${detail}`);
  }

  return payload as T;
}

export function resolveFacebookPageId(env: Env): string {
  return requireSecret(env.FACEBOOK_PAGE_ID, 'FACEBOOK_PAGE_ID');
}

export function resolveFacebookPageToken(env: Env): string {
  return requireSecret(env.FACEBOOK_PAGE_ACCESS_TOKEN, 'FACEBOOK_PAGE_ACCESS_TOKEN');
}

/** Official Graph API Page feed publish — message + optional link. */
export async function publishPageFeedPost(
  env: Env,
  text: string,
  link?: string | null,
): Promise<FacebookPublishResult> {
  const accessToken = resolveFacebookPageToken(env);
  const pageId = resolveFacebookPageId(env);
  const cleaned = text.trim();
  if (!cleaned) {
    throw new EngineError(400, 'invalid_text', 'Post text is required.');
  }

  const params = new URLSearchParams({ message: cleaned });
  const linkUrl = link?.trim();
  if (linkUrl) params.set('link', linkUrl);

  const published = await facebookRequest<{ id?: string }>(
    `/${encodeURIComponent(pageId)}/feed`,
    accessToken,
    {
      method: 'POST',
      body: params.toString(),
    },
  );

  if (!published.id) {
    throw new EngineError(502, 'facebook_post_missing', 'Facebook did not return a post id.');
  }

  const permalink = await resolveFacebookPermalink(accessToken, published.id);

  return {
    postId: published.id,
    pageId,
    text: cleaned,
    permalink,
  };
}

export async function resolveFacebookPermalink(
  accessToken: string,
  postId: string,
): Promise<string | null> {
  try {
    const media = await facebookRequest<{ permalink_url?: string }>(
      `/${encodeURIComponent(postId)}?fields=permalink_url`,
      accessToken,
    );
    if (media.permalink_url) return media.permalink_url;
    return `https://www.facebook.com/${encodeURIComponent(postId)}`;
  } catch {
    return `https://www.facebook.com/${encodeURIComponent(postId)}`;
  }
}

export async function getFacebookAuthStatus(env: Env): Promise<FacebookAuthStatus> {
  const pageId = env.FACEBOOK_PAGE_ID?.trim() || '';
  const token = env.FACEBOOK_PAGE_ACCESS_TOKEN?.trim() || '';
  const configured = Boolean(pageId && token);

  if (!configured) {
    return {
      configured: false,
      pageIdConfigured: Boolean(pageId),
      tokenConfigured: Boolean(token),
      ok: false,
      pageId: pageId || null,
      pageName: null,
      error: !pageId && !token
        ? 'FACEBOOK_PAGE_ID and FACEBOOK_PAGE_ACCESS_TOKEN are not configured.'
        : !pageId
          ? 'FACEBOOK_PAGE_ID is not configured.'
          : 'FACEBOOK_PAGE_ACCESS_TOKEN is not configured.',
    };
  }

  try {
    const page = await facebookRequest<{ id?: string; name?: string }>(
      `/${encodeURIComponent(pageId)}?fields=id,name`,
      token,
    );
    return {
      configured: true,
      pageIdConfigured: true,
      tokenConfigured: true,
      ok: Boolean(page.id),
      pageId: page.id || pageId,
      pageName: page.name || null,
      error: page.id ? null : 'Facebook page lookup returned no id.',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      configured: true,
      pageIdConfigured: true,
      tokenConfigured: true,
      ok: false,
      pageId,
      pageName: null,
      error: message,
    };
  }
}

export async function deleteFacebookPost(
  env: Env,
  postId: string,
): Promise<{ deleted: boolean; postId: string; raw: unknown }> {
  const accessToken = resolveFacebookPageToken(env);
  const id = postId.trim();
  if (!id) {
    throw new EngineError(400, 'invalid_post_id', 'Facebook post id is required.');
  }

  try {
    const raw = await facebookRequest<unknown>(`/${encodeURIComponent(id)}`, accessToken, {
      method: 'DELETE',
    });
    return { deleted: true, postId: id, raw };
  } catch (error) {
    if (error instanceof EngineError) {
      throw new EngineError(
        error.status,
        error.code === 'facebook_api_error' ? 'facebook_delete_failed' : error.code,
        error.message,
      );
    }
    throw error;
  }
}
