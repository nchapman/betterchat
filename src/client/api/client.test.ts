import { describe, expect, it, vi } from 'vitest';
import { createApiClient, normalizeServerUrl } from './client';

const info = {
  name: 'BetterChat',
  apiVersion: 1,
  serverId: 'af7fa2a9-20cd-4327-9e9d-cb2f205849d1',
  status: 'scaffold',
  capabilities: { authentication: false, chat: false },
};

describe('server URL', () => {
  it('normalizes trailing slashes and retains deployment prefixes', () => {
    expect(normalizeServerUrl(' https://chat.example.com/workspace/// ')).toBe(
      'https://chat.example.com/workspace',
    );
  });

  it.each([
    '/relative',
    'not a url',
    'file:///tmp',
    'https://user:secret@example.com',
    'https://example.com?q=1',
    'https://example.com#fragment',
  ])('rejects unsafe or ambiguous URL %s', (url) => {
    expect(() => normalizeServerUrl(url)).toThrow();
  });
});

describe('API client', () => {
  it('uses the selected server prefix without sending credentials', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(info));
    const client = createApiClient('https://example.com/betterchat/', fetcher);
    expect(await client.getServerInfo()).toEqual(info);
    expect(fetcher).toHaveBeenCalledWith(
      'https://example.com/betterchat/api/v1/info',
      expect.objectContaining({ credentials: 'omit', redirect: 'error' }),
    );
  });

  it('explains HTTP failures', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 503 }));
    await expect(
      createApiClient('http://localhost:3000', fetcher).getServerInfo(),
    ).rejects.toThrow('HTTP 503');
  });

  it('rejects incompatible API responses', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ...info, apiVersion: 2 }));
    await expect(
      createApiClient('http://localhost:3000', fetcher).getServerInfo(),
    ).rejects.toThrow('not compatible');
  });

  it('propagates caller cancellation to the request', async () => {
    const controller = new AbortController();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(info));
    await createApiClient('http://localhost:3000', fetcher).getServerInfo(
      controller.signal,
    );
    controller.abort();
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });
});
