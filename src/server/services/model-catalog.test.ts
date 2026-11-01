import { describe, expect, it } from 'vitest';
import { ModelCatalogService } from './model-catalog.js';

const config = {
  baseURL: 'http://localhost:11313/v1',
  model: 'local/gguf',
  apiKey: 'private-key',
};
const json = (value: unknown) => Response.json(value);

describe('model discovery and optional metadata', () => {
  it('keeps endpoint IDs authoritative and enriches only an unambiguous exact metadata match', async () => {
    const requests: {
      url: string;
      headers: Headers;
      redirect: RequestRedirect | undefined;
    }[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      requests.push({
        url: String(url),
        headers: new Headers(init?.headers),
        redirect: init?.redirect,
      });
      if (String(url).endsWith('/api.json'))
        return json({
          vendor: {
            models: {
              known: {
                id: 'known',
                name: 'Known model',
                limit: { context: 8192 },
              },
              unrelated: { id: 'not-served', name: 'Do not list me' },
            },
          },
        });
      return json({ data: [{ id: 'known' }, { id: 'local/gguf' }] });
    };
    const result = await new ModelCatalogService(config, fetcher).list();
    expect(result.models).toEqual([
      { id: 'local/gguf', name: 'local/gguf' },
      {
        id: 'known',
        name: 'Known model',
        contextWindow: 8192,
        metadataSource: 'models.dev',
      },
    ]);
    expect(requests[0]?.headers.get('Authorization')).toBe(
      'Bearer private-key',
    );
    expect(requests[1]?.headers.has('Authorization')).toBe(false);
    expect(requests.every((request) => request.redirect === 'error')).toBe(
      true,
    );
  });

  it('falls back to the configured default when both external services fail', async () => {
    const fetcher: typeof fetch = async () => {
      throw new Error('secret provider details');
    };
    const result = await new ModelCatalogService(config, fetcher).list();
    expect(result.models).toEqual([{ id: 'local/gguf', name: 'local/gguf' }]);
    expect(result.metadataStatus).toBe('unavailable');
    expect(result.discoveryWarning).toContain('manually');
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('does not infer metadata for IDs shared by multiple providers', async () => {
    const fetcher: typeof fetch = async (url) =>
      String(url).endsWith('/api.json')
        ? json({
            a: { models: { m: { id: 'local/gguf', name: 'A' } } },
            b: { models: { m: { id: 'local/gguf', name: 'B' } } },
          })
        : json({ data: [] });
    expect(
      (await new ModelCatalogService(config, fetcher).list()).models[0],
    ).toEqual({ id: 'local/gguf', name: 'local/gguf' });
  });

  it('bounds responses and coalesces concurrent discovery requests', async () => {
    let calls = 0;
    const fetcher: typeof fetch = async (url) => {
      calls++;
      return String(url).endsWith('/api.json')
        ? json({})
        : new Response('x'.repeat(2_000_001));
    };
    const service = new ModelCatalogService(config, fetcher);
    const [first, second] = await Promise.all([service.list(), service.list()]);
    expect(first).toEqual(second);
    expect(first.discoveryWarning).toBeDefined();
    await service.list();
    expect(calls).toBe(2);
  });
});
