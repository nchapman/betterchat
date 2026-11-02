import { useEffect, useRef, useState } from 'react';
import type { createAccountChatClient } from '../../api/chat';
import { callbackUri, pendingKey } from '../../platform/mcp-oauth';
type Client = ReturnType<typeof createAccountChatClient>;
export function McpAuthorization({
  client,
  id,
  onStatus,
}: {
  client: Client;
  id: string;
  onStatus: (authorized: boolean | undefined) => void;
}) {
  const [authorized, setAuthorized] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const cleanup = useRef<() => void>(() => {});
  const generation = useRef(0);
  const statusCallback = useRef(onStatus);
  useEffect(() => {
    statusCallback.current = onStatus;
  }, [onStatus]);
  useEffect(() => {
    const current = ++generation.current;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (generation.current === current) {
        setAuthorized(false);
        statusCallback.current(undefined);
      }
    });
    void client
      .mcpOAuthStatus(id, controller.signal)
      .then((status) => {
        if (generation.current === current) {
          setAuthorized(status.authorized);
          statusCallback.current(status.authorized);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError('Unable to load MCP authorization status.');
      });
    return () => {
      // Invalidate asynchronous responses before closing the transaction.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      generation.current++;
      controller.abort();
      cleanup.current();
    };
  }, [client, id]);
  async function authorize() {
    const popup = window.open('about:blank', '_blank');
    if (!popup) {
      setError('Allow popups to authorize MCP. No authorization was started.');
      return;
    }
    cleanup.current();
    const current = generation.current;
    const controller = new AbortController();
    let channel: BroadcastChannel | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let accepted = false;
    const dispose = () => {
      if (!accepted) controller.abort();
      channel?.close();
      popup.close();
      clearInterval(timer);
    };
    cleanup.current = dispose;
    setBusy(true);
    setAuthorized(false);
    statusCallback.current(false);
    setError('');
    try {
      const redirectUri = callbackUri(window.location.href);
      const start = await client.startMcpOAuth(
        id,
        redirectUri,
        controller.signal,
      );
      if (generation.current !== current) return;
      const nonce = crypto.randomUUID(),
        channelName = `betterchat-mcp-${crypto.randomUUID()}`;
      channel = new BroadcastChannel(channelName);
      channel.onmessage = async ({ data }) => {
        if (
          accepted ||
          generation.current !== current ||
          data?.nonce !== nonce ||
          data?.state !== start.state
        )
          return;
        accepted = true;
        channel?.close();
        clearInterval(timer);
        if (data.error) {
          if (generation.current === current) {
            setError('MCP authorization was denied. Start again to authorize.');
            setBusy(false);
          }
          dispose();
          return;
        }
        try {
          if (
            typeof data.code !== 'string' ||
            !data.code ||
            data.code.length > 8192
          )
            throw new Error('Invalid MCP authorization response.');
          await client.completeMcpOAuth(
            id,
            start.state,
            data.code,
            new AbortController().signal,
          );
          const status = await client.mcpOAuthStatus(
            id,
            new AbortController().signal,
          );
          if (generation.current === current) {
            setAuthorized(status.authorized);
            statusCallback.current(status.authorized);
          }
        } catch {
          if (generation.current === current)
            setError(
              'Authorization could not be confirmed. Reload authorization status before trying again; completion is never automatically retried.',
            );
        } finally {
          dispose();
          if (generation.current === current) setBusy(false);
        }
      };
      popup.sessionStorage.setItem(
        pendingKey,
        JSON.stringify({
          state: start.state,
          nonce,
          channelName,
          expiresAt: start.expiresAt,
          redirectUri,
        }),
      );
      popup.opener = null;
      popup.location.replace(start.authorizationUrl);
      timer = setInterval(() => {
        if (Date.now() >= Date.parse(start.expiresAt)) {
          dispose();
          setBusy(false);
          setError('MCP authorization expired. Start again.');
        }
      }, 1000);
    } catch {
      dispose();
      if (generation.current === current) {
        setBusy(false);
        setError(
          'Cannot start MCP authorization. Check popup storage and browser channel support, then try again.',
        );
      }
    }
  }
  return (
    <section aria-label="MCP authorization status">
      <p>
        {authorized
          ? 'MCP authorized for your account.'
          : 'MCP is not authorized for your account.'}{' '}
        Members authorize only their own access to shared connections.
      </p>
      <button type="button" disabled={busy} onClick={() => void authorize()}>
        Authorize MCP
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          cleanup.current();
          setBusy(true);
          statusCallback.current(undefined);
          try {
            await client.disconnectMcpOAuth(id, new AbortController().signal);
            setAuthorized(false);
            statusCallback.current(false);
          } catch {
            setError('Unable to disconnect MCP authorization. Reload status.');
          } finally {
            setBusy(false);
          }
        }}
      >
        Disconnect MCP authorization
      </button>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
