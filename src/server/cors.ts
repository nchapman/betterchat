import type { Context, Next } from 'hono';
import { HttpError } from './http.js';

/**
 * Origins packaged desktop apps report from their webview. Tauri uses
 * `tauri://localhost` on macOS/Linux and `http://tauri.localhost` on Windows.
 */
const TAURI_ORIGINS = new Set([
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
]);

/**
 * Origins the Tauri dev server serves the desktop UI from during `tauri dev`.
 * The webview loads the frontend from a local dev server (port 1420 by
 * convention), which is cross-origin to the API only while developing.
 */
const TAURI_DEV_ORIGINS = new Set([
  'http://127.0.0.1:1420',
  'http://localhost:1420',
]);

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Normalizes an origin or Host header to `host:port`, filling in the default
 * port for the scheme. Returns null when the value cannot be parsed.
 */
function hostPort(value: string, scheme: 'http:' | 'https:'): string | null {
  const host = value.trim().toLowerCase();
  if (!host) return null;
  let name = host;
  let port = '';
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    if (end === -1) return null;
    name = host.slice(0, end + 1);
    port = host.slice(end + 1).replace(':', '');
  } else {
    const index = host.lastIndexOf(':');
    if (index !== -1) {
      name = host.slice(0, index);
      port = host.slice(index + 1);
    }
  }
  if (!name) return null;
  if (!port) port = scheme === 'https:' ? '443' : '80';
  return `${name}:${port}`;
}

/**
 * Whether `origin` may call the API. Allowed when it is a packaged desktop
 * origin, one of the configured extra origins, the request's own origin, or a
 * host:port that matches the request's Host header (same-origin, proxy-aware).
 */
export function isAllowedOrigin(
  origin: string,
  hostHeader: string,
  requestOrigin: string,
  extraOrigins: string[],
): boolean {
  const value = origin.trim().toLowerCase();
  if (!value) return false;
  if (TAURI_ORIGINS.has(value) || TAURI_DEV_ORIGINS.has(value)) return true;
  if (extraOrigins.some((extra) => extra.trim().toLowerCase() === value))
    return true;
  if (requestOrigin && value === requestOrigin.toLowerCase()) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const scheme = parsed.protocol;
  const originHostPort = hostPort(`${parsed.hostname}:${parsed.port}`, scheme);
  return (
    originHostPort !== null && hostPort(hostHeader, scheme) === originHostPort
  );
}

/**
 * Cross-origin access control for the API. Sets CORS headers for allowed
 * origins and rejects state-changing requests from origins that are not
 * allowed (CSRF). Same-origin web clients are unaffected.
 */
export function corsCsrf(extraOrigins: string[]) {
  return async (c: Context, next: Next) => {
    const origin = (c.req.header('origin') ?? '').trim();
    const hostHeader = (c.req.header('host') ?? '').trim();
    let requestOrigin = '';
    try {
      requestOrigin = new URL(c.req.url).origin;
    } catch {
      // Unusual request URL; treat as having no same-origin fallback.
    }
    const allowed =
      origin !== '' &&
      isAllowedOrigin(origin, hostHeader, requestOrigin, extraOrigins);

    if (c.req.method === 'OPTIONS') {
      c.header('Vary', 'Origin');
      if (allowed) {
        c.header('Access-Control-Allow-Origin', origin);
        c.header(
          'Access-Control-Allow-Methods',
          'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        );
        c.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        c.header('Access-Control-Allow-Credentials', 'true');
      }
      return c.body(null, 204);
    }

    // A browser only auto-sends credentials for same-site requests, so a
    // state-changing request from an un-allowed origin cannot be trusted.
    if (MUTATING_METHODS.has(c.req.method) && origin !== '' && !allowed)
      throw new HttpError(403, 'Cross-origin request blocked.');

    await next();

    c.header('Vary', 'Origin');
    if (allowed) {
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Access-Control-Allow-Credentials', 'true');
    }
  };
}
