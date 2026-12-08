/**
 * Where the API lives. The web build talks to its own origin (empty base URL,
 * cookie auth). The desktop build points at a chosen server and authenticates
 * with a bearer token, because a webview cannot rely on a cross-site cookie.
 */
const STORAGE_KEY = 'betterchat:connection';

interface Connection {
  /** Server base URL without a trailing slash, or '' for same-origin. */
  serverUrl: string;
  /** Bearer session token for desktop/mobile clients. */
  token: string | null;
}

function normalize(url: string) {
  return url.trim().replace(/\/+$/, '');
}

function load(): Connection {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Connection>;
      if (typeof parsed.serverUrl === 'string')
        return {
          serverUrl: normalize(parsed.serverUrl),
          token: typeof parsed.token === 'string' ? parsed.token : null,
        };
    }
  } catch {
    // Unavailable or corrupt storage: fall back to same-origin.
  }
  return { serverUrl: '', token: null };
}

let connection = load();

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(connection));
  } catch {
    // Storage may be disabled; keep the in-memory value.
  }
}

/** True in the packaged desktop build (vite `--mode standalone`). */
export function isDesktop(): boolean {
  return import.meta.env.MODE === 'standalone';
}

/** The configured server base URL ('' means same-origin). */
export function getServerUrl(): string {
  return connection.serverUrl;
}

export function hasServer(): boolean {
  return connection.serverUrl !== '';
}

/** Points the client at a server (desktop only) and stores it. */
export function setServer(serverUrl: string) {
  connection = { serverUrl: normalize(serverUrl), token: null };
  save();
}

/** Stores the bearer token returned by login/setup. */
export function setToken(token: string | null) {
  connection = { ...connection, token };
  save();
}

export function getToken(): string | null {
  return connection.token;
}

/** Clears the stored token (logout) but keeps the server address. */
export function clearToken() {
  connection = { ...connection, token: null };
  save();
}
