import { metric } from '@vercel/functions';
import { createKapdaService } from './backend-service.mjs';
import {
  buildSessionCookieHeaders,
  clearSessionCookieHeaders,
  isHttpsRequest,
  parseCookies,
} from './supabase-client.mjs';

function emitMetric(name, value, tags) {
  try {
    metric(name, value, tags);
  } catch {
    // metric() is a safe no-op locally; never fail request handling
  }
}

function normalizeMetricRoute(path) {
  if (path.startsWith('/auth/')) return path;
  const seg = path.split('/').filter(Boolean)[0] || 'root';
  return `/${seg}`;
}

function jsonResponse(status, body, extraCookies = []) {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  for (const cookie of extraCookies) {
    headers.append('Set-Cookie', cookie);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export function createApiRouter(service = createKapdaService({ useEdgeFallback: true })) {
  return async function handleApiRequest(request) {
    const startedAt = performance.now();
    const method = request.method.toUpperCase();
    const url = new URL(request.url, 'http://localhost');
    let path = url.pathname;
    if (path.startsWith('/api')) {
      path = path.slice(4) || '/';
    }
    const isHttps = isHttpsRequest(request);

    if (method === 'OPTIONS') {
      return jsonResponse(200, { ok: true });
    }

    const cookies = parseCookies(request.headers.get('cookie') || '');
    const authHdr = request.headers.get('authorization') || '';
    const bearerToken = authHdr.toLowerCase().startsWith('bearer ')
      ? authHdr.slice(7).trim()
      : '';
    const accessToken = bearerToken || cookies.kb_access_token || '';
    const refreshToken = cookies.kb_refresh_token || '';

    let body = {};
    if (!['GET', 'HEAD'].includes(method)) {
      try {
        const text = await request.text();
        body = text ? JSON.parse(text) : {};
      } catch {
        return jsonResponse(400, { ok: false, error: 'Invalid JSON request payload.' });
      }
    }

    let result;
    try {
      if (method === 'GET' && (path === '/' || path === '/health')) {
        return jsonResponse(200, (await service.health()).body);
      }

      if (method === 'GET' && path === '/bootstrap') {
        result = await service.bootstrap(accessToken, refreshToken);
      } else if (method === 'GET' && path === '/auth/me') {
        const boot = await service.bootstrap(accessToken, refreshToken);
        if (!boot.body?.user) {
          result = { status: 401, body: { ok: false, error: 'Not signed in.' } };
        } else {
          result = {
            status: 200,
            refreshedSession: boot.refreshedSession,
            body: { ok: true, user: boot.body.user },
          };
        }
      } else if (method === 'POST' && path === '/auth/login') {
        result = await service.login(body);
        emitMetric('auth.login', 1, { outcome: result.status === 200 ? 'success' : 'error' });
      } else if (method === 'POST' && path === '/auth/register') {
        result = await service.register(body);
        emitMetric('auth.register', 1, { outcome: result.status === 201 ? 'success' : 'error' });
      } else if (method === 'POST' && path === '/auth/logout') {
        return jsonResponse(200, { ok: true }, clearSessionCookieHeaders(isHttps));
      } else if (method === 'POST' && path === '/auth/forgot-password') {
        result = await service.forgotPassword(body, url.origin);
      } else if (method === 'POST' && path === '/auth/reset-password') {
        result = await service.resetPasswordWithToken(body);
      } else if (method === 'PATCH' && path === '/auth/password') {
        result = await service.changePassword(accessToken, refreshToken, body);
      } else if (method === 'GET' && path === '/products') {
        result = await service.getProducts(url.searchParams, accessToken, refreshToken);
      } else if (method === 'GET' && path === '/payments/config') {
        result = await service.paymentConfig();
      } else if (method === 'POST' && path === '/ai/match') {
        result = await service.aiMatch(body);
      } else if (method === 'GET' && path === '/ai/status') {
        result = await service.aiStatus();
      } else if (method === 'POST' && path === '/ai/copilot') {
        result = await service.aiCopilot(body);
        emitMetric('ai.copilot', 1, { outcome: result.status === 200 ? 'success' : 'error' });
      } else if (method === 'POST' && path === '/ai/parse-requirement') {
        result = await service.aiParseRequirement(body);
      } else if (method === 'POST' && path === '/ai/analyze-image') {
        result = await service.aiAnalyzeImage(body);
        emitMetric('ai.vision_search', 1, { outcome: result.status === 200 ? 'success' : 'error' });
      } else if (method === 'POST' && path === '/ai/extract-spec') {
        result = await service.aiExtractSpec(body);
      } else if (method === 'POST' && path === '/ai/negotiate') {
        result = await service.aiNegotiate(body);
      } else if (method === 'GET' && path === '/forecast') {
        result = await service.forecast(url.searchParams.get('category'));
      } else if (method === 'POST' && path === '/ai/deadstock') {
        result = await service.deadstockRisk(body);
      } else if (method === 'POST' && path === '/contact') {
        result = await service.contactInquiry(body);
      } else {
        result = await service.mutate(accessToken, refreshToken, method, path + (url.search || ''), body);
        if (method === 'POST' && path.includes('orders')) {
          emitMetric('orders.created', 1, { outcome: result.status < 300 ? 'success' : 'error' });
        } else if (method === 'POST' && path.startsWith('/rfqs')) {
          emitMetric('rfqs.created', 1, { outcome: result.status < 300 ? 'success' : 'error' });
        }
      }

      const extraCookies = [];
      if (result.session) {
        extraCookies.push(...buildSessionCookieHeaders(result.session, isHttps));
      } else if (result.refreshedSession) {
        extraCookies.push(...buildSessionCookieHeaders(result.refreshedSession, isHttps));
      }

      const routeTag = normalizeMetricRoute(path);
      emitMetric('api.request', 1, {
        method,
        route: routeTag,
        outcome: result.status < 400 ? 'success' : 'error',
      });
      emitMetric('api.duration_ms', Math.round(performance.now() - startedAt), { route: routeTag });

      return jsonResponse(result.status, result.body, extraCookies);
    } catch (error) {
      console.error('Kapda Bazaar API error:', method, path, error);
      emitMetric('api.request', 1, {
        method,
        route: normalizeMetricRoute(path),
        outcome: 'error',
      });
      return jsonResponse(500, {
        ok: false,
        error: error instanceof Error ? error.message : 'Internal server error.',
      });
    }
  };
}
