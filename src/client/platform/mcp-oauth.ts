export const pendingKey = 'betterchat.mcp-oauth.pending';
export type Pending = {
  state: string;
  nonce: string;
  channelName: string;
  expiresAt: string;
  redirectUri: string;
};
export function callbackUri(href: string) {
  const url = new URL('.', href);
  url.search = '?mcp_oauth_callback=1';
  return url.href;
}
export function captureCallback(
  browser: Pick<Window, 'location' | 'history' | 'sessionStorage'>,
) {
  const url = new URL(browser.location.href);
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  const denied = url.searchParams.has('error');
  browser.history.replaceState(
    null,
    '',
    url.pathname + '?mcp_oauth_callback=1',
  );
  let pending: Pending;
  try {
    const raw = browser.sessionStorage.getItem(pendingKey);
    browser.sessionStorage.removeItem(pendingKey);
    pending = JSON.parse(raw ?? 'null');
    if (
      !pending ||
      pending.state !== state ||
      !state ||
      state.length > 512 ||
      !/^[a-f0-9-]{36}$/.test(pending.nonce) ||
      !/^betterchat-mcp-[a-f0-9-]{36}$/.test(pending.channelName) ||
      !Number.isFinite(Date.parse(pending.expiresAt)) ||
      Date.parse(pending.expiresAt) <= Date.now() ||
      pending.redirectUri !== callbackUri(url.href) ||
      (!denied && (!code || code.length > 8192))
    )
      throw new Error();
  } catch {
    throw new Error(
      'No matching, unexpired local MCP authorization. Return to BetterChat and start again.',
    );
  }
  return {
    channelName: pending.channelName,
    message: {
      state,
      nonce: pending.nonce,
      ...(denied ? { error: 'MCP authorization was denied.' } : { code }),
    },
  };
}
