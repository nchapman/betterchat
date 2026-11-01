const SERVER_URL_KEY = 'betterchat.server-url';

export function readServerPreference(): string | null {
  try {
    return window.localStorage.getItem(SERVER_URL_KEY);
  } catch {
    return null;
  }
}

export function saveServerPreference(url: string | null): void {
  try {
    if (url === null) window.localStorage.removeItem(SERVER_URL_KEY);
    else window.localStorage.setItem(SERVER_URL_KEY, url);
  } catch {
    // Restricted storage must not prevent connecting for the current session.
  }
}

export function defaultServerUrl(): string {
  // A reverse proxy may mount the app under a prefix. Routes are not in use yet;
  // preserve the entry page's directory rather than assuming the origin root.
  return new URL('.', window.location.href).href;
}
