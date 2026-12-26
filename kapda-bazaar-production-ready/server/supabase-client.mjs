import { createClient } from '@supabase/supabase-js';

export const DEFAULT_SUPABASE_URL = 'https://gnlbpkbhjgupnipxcmof.supabase.co';
export const DEFAULT_SUPABASE_PUBLISHABLE_KEY =
  'sb_publishable_kYp-9MVB70aMcDKu-7-OuQ_JDUaDUvL';

export function getSupabaseConfig() {
  const url = process.env.SUPABASE_URL || DEFAULT_SUPABASE_URL;
  const publishableKey =
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    DEFAULT_SUPABASE_PUBLISHABLE_KEY;
  const secretKey =
    process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  return { url, publishableKey, secretKey };
}

export function createPublicSupabaseClient() {
  const { url, publishableKey } = getSupabaseConfig();
  return createClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function createUserSupabaseClient(accessToken) {
  const { url, publishableKey } = getSupabaseConfig();
  return createClient(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: accessToken
      ? { headers: { Authorization: `Bearer ${accessToken}` } }
      : undefined,
  });
}

export function createAdminSupabaseClient() {
  const { url, secretKey } = getSupabaseConfig();
  if (!secretKey) return null;
  return createClient(url, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function parseCookies(cookieHeader = '') {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function isHttpsRequest(request) {
  try {
    const proto = request.headers.get('x-forwarded-proto');
    if (proto) return proto.split(',')[0].trim().toLowerCase() === 'https';
    return new URL(request.url).protocol === 'https:';
  } catch {
    return process.env.NODE_ENV === 'production';
  }
}

export function buildSessionCookieHeaders(session, isHttps) {
  if (!session?.access_token) return [];
  const secureFlag = isHttps ? '; Secure' : '';
  const accessMaxAge = Number(session.expires_in) > 0 ? Number(session.expires_in) : 3600;
  const refreshMaxAge = 60 * 60 * 24 * 30;
  const headers = [
    `kb_access_token=${encodeURIComponent(session.access_token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${accessMaxAge}${secureFlag}`,
  ];
  if (session.refresh_token) {
    headers.push(
      `kb_refresh_token=${encodeURIComponent(session.refresh_token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${refreshMaxAge}${secureFlag}`
    );
  }
  return headers;
}

export function clearSessionCookieHeaders(isHttps) {
  const secureFlag = isHttps ? '; Secure' : '';
  return [
    `kb_access_token=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secureFlag}`,
    `kb_refresh_token=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secureFlag}`,
  ];
}

export async function invokeSupabaseEdgeFunction(fnName, method, pathSuffix, body, accessToken) {
  const { url, publishableKey } = getSupabaseConfig();
  const target = `${url}/functions/v1/${fnName}${pathSuffix}`;
  const headers = {
    apikey: publishableKey,
    'Content-Type': 'application/json',
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  const res = await fetch(target, {
    method,
    headers,
    body: body !== undefined && method !== 'GET' ? JSON.stringify(body) : undefined,
  });
  let payload = {};
  try {
    payload = await res.json();
  } catch {
    payload = { ok: false, error: `Upstream Edge Function error (${res.status})` };
  }
  return { status: res.status, data: payload };
}
