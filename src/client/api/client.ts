import type { ApiErrorBody } from '../../shared/api';
import { getServerUrl, getToken } from './connection';

/** An error response from the API, with its user-facing message. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

let onUnauthorized = () => {};

export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

export function notifyUnauthorized() {
  onUnauthorized();
}

/** Reads the `{ error }` message from a failed response. */
export async function errorFromResponse(response: Response) {
  if (response.status === 401) notifyUnauthorized();
  let message = `Request failed (${response.status}).`;
  try {
    const body = (await response.json()) as Partial<ApiErrorBody>;
    if (body.error) message = body.error;
  } catch {
    // Not JSON; keep the generic message.
  }
  return new ApiError(response.status, message);
}

type RequestOptions = Omit<RequestInit, 'body'> & {
  json?: unknown;
  body?: BodyInit;
};

/** Calls the API and returns the parsed JSON body (undefined for 204). */
export async function api<T = void>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const { json, ...init } = options;
  const headers = new Headers(init.headers);
  if (json !== undefined) headers.set('Content-Type', 'application/json');
  // Desktop/mobile clients authenticate with a bearer token; the web client
  // relies on the same-origin session cookie instead.
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(`${getServerUrl()}/api${path}`, {
    ...init,
    headers,
    body: json !== undefined ? JSON.stringify(json) : init.body,
  });
  if (!response.ok) throw await errorFromResponse(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/**
 * Like api(), but returns the raw Response for streaming endpoints. `path`
 * already includes the /api prefix. Applies the configured server base URL and
 * bearer token so desktop clients reach their server, not the webview origin.
 */
export function apiFetch(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  return fetch(`${getServerUrl()}${path}`, { ...init, headers });
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong.';
}
