// http.js — shared HTTP helpers for every endpoint (ARCHITECTURE.md §9).
// Every API response carries the security headers from §9.7. Errors use one
// shape: { error: "<code>", message: "<human-readable>" }.

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (message, code = 'bad_request') => new ApiError(400, code, message);
export const unauthorized = (message = 'Sign in required.', code = 'unauthorized') =>
  new ApiError(401, code, message);
export const forbidden = (message = 'Not allowed.', code = 'forbidden') =>
  new ApiError(403, code, message);
export const notFound = (message = 'Not found.', code = 'not_found') =>
  new ApiError(404, code, message);
export const tooManyRequests = (retryAfterSeconds) =>
  new ApiError(429, 'rate_limited', 'Too many requests. Please try again shortly.');

export function securityHeaders() {
  return {
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
  };
}

export function ok(body, status = 200, extraHeaders = {}) {
  return { status, headers: { ...securityHeaders(), ...extraHeaders }, body };
}

export function errorResponse(err) {
  const status = err instanceof ApiError ? err.status : 500;
  const code = err instanceof ApiError ? err.code : 'internal_error';
  const message =
    err instanceof ApiError ? err.message : 'Something went wrong. Please try again later.';
  const headers = securityHeaders();
  if (status === 429 && err.retryAfter) headers['retry-after'] = String(err.retryAfter);
  return { status, headers, body: { error: code, message } };
}

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function sessionCookieHeader(token, { maxAgeSeconds, secure, cookieName = process.env.SESSION_COOKIE_NAME || 'lpa_session' }) {
  const parts = [
    `${cookieName}=${token}`,
    'HttpOnly',
    'Path=/',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookieHeader(secure, cookieName = process.env.SESSION_COOKIE_NAME || 'lpa_session') {
  const parts = [`${cookieName}=`, 'HttpOnly', 'Path=/', 'SameSite=Lax', 'Max-Age=0'];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

// CSRF: the API is same-origin by design (ARCHITECTURE.md §7.1). Every
// state-changing request whose Origin header is present and does not match
// the site's own origin is rejected. When APP_URL is unset (local tests),
// the check is skipped — the check is only meaningful with a real origin.
export function checkOrigin(ctx, req) {
  const method = (req.method || 'GET').toUpperCase();
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return;
  const origin = req.headers?.origin;
  if (!origin || !ctx.config.appUrl) return;
  let expected;
  try {
    expected = new URL(ctx.config.appUrl).origin;
  } catch {
    return;
  }
  if (origin !== expected) throw forbidden('Request origin is not allowed.', 'bad_origin');
}

export function clientIp(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (forwarded) return String(forwarded).split(',')[0].trim();
  return req.ip || null;
}

export function userAgent(req) {
  return req.headers?.['user-agent'] || null;
}
