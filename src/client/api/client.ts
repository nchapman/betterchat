import { API_PATH, serverInfoSchema, type ServerInfo } from '../../shared/api';

export function normalizeServerUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error(
      'Enter a complete server URL, such as https://chat.example.com.',
    );
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      'Use an HTTP(S) server URL without credentials, query parameters, or a fragment.',
    );
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export function createApiClient(
  serverUrl: string,
  fetcher: typeof fetch = globalThis.fetch,
) {
  const baseUrl = normalizeServerUrl(serverUrl);
  return {
    baseUrl,
    async getServerInfo(signal?: AbortSignal): Promise<ServerInfo> {
      const timeout = AbortSignal.timeout(10_000);
      const response = await fetcher(`${baseUrl}${API_PATH}/info`, {
        headers: { Accept: 'application/json' },
        // Discovery never sends credentials, even to an explicitly selected host.
        credentials: 'omit',
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!response.ok) {
        throw new Error(
          `Server returned HTTP ${response.status}. Check the server URL and try again.`,
        );
      }
      const parsed = serverInfoSchema.safeParse(await response.json());
      if (!parsed.success) {
        throw new Error(
          'This server is not compatible with this version of BetterChat.',
        );
      }
      return parsed.data;
    },
  };
}
