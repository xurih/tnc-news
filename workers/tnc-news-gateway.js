/**
 * Thin gateway for the public tnc-news Worker.
 * Keeps existing static assets, proxies news SSR/sitemap to tnc-engine.
 * No secrets live here.
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/__gateway_health') {
      return Response.json({
        ok: true,
        service: 'tnc-news-gateway',
        hasServiceBinding: Boolean(env.ENGINE),
        engineOrigin: env.ENGINE_ORIGIN || null,
      });
    }

    if (
      path === '/sitemap-news.xml' ||
      path.startsWith('/news/') ||
      path === '/v1/public/feed' ||
      path.startsWith('/v1/public/articles/') ||
      path.startsWith('/v1/public/media/')
    ) {
      const headers = new Headers(request.headers);
      headers.delete('host');
      headers.set('accept-encoding', 'identity');

      if (env.ENGINE) {
        const engineReq = new Request(`https://tnc-engine.internal${path}${url.search}`, {
          method: 'GET',
          headers,
        });
        const upstream = await env.ENGINE.fetch(engineReq);
        const outHeaders = new Headers(upstream.headers);
        outHeaders.set('x-tnc-gateway', 'service-binding');
        return new Response(upstream.body, {
          status: upstream.status,
          headers: outHeaders,
        });
      }

      const engineOrigin = (env.ENGINE_ORIGIN || 'https://tnc-engine.xluc640.workers.dev').replace(
        /\/$/,
        '',
      );
      const target = new URL(path + url.search, engineOrigin + '/');
      const upstream = await fetch(target.toString(), {
        method: 'GET',
        headers,
        redirect: 'manual',
      });
      const outHeaders = new Headers(upstream.headers);
      outHeaders.set('x-tnc-gateway', 'engine-proxy');
      outHeaders.set('x-tnc-upstream', target.toString());
      return new Response(upstream.body, {
        status: upstream.status,
        headers: outHeaders,
      });
    }

    return env.ASSETS.fetch(request);
  },
};
