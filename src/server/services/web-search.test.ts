import { expect, it } from 'vitest';
import { WebSearchService } from './web-search.js';
import { createWebSearchFixture } from '../../../tests/fixtures/web-search.js';
const config = {
  parallelKey: 'fixture-search-key',
  braveKey: 'fixture-search-key',
  retentionConfirmed: true,
  parallelUrl: 'http://fixture/parallel',
  braveUrl: 'http://fixture/brave',
};
it('calls each documented API with only its own credential and normalizes scoped, expiring source previews', async () => {
  const fixture = createWebSearchFixture();
  let now = Date.now();
  const calls: { url: string; headers: Headers }[] = [];
  const service = new WebSearchService(
    config,
    async (input, init) => {
      expect(init?.redirect).toBe('error');
      calls.push({ url: String(input), headers: new Headers(init?.headers) });
      return fixture.app.request(String(input), init);
    },
    () => now,
  );
  for (const provider of ['parallel', 'brave'] as const) {
    const result = await service.search(
      'alice',
      provider,
      'Earth orbit period',
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      provider,
      query: 'Earth orbit period',
      sources: [{ url: 'https://example.com/orbits', truncated: false }],
    });
    expect(service.select('alice', result.id, [result.sources[0]!.id])).toEqual(
      result,
    );
    expect(() =>
      service.select('bob', result.id, [result.sources[0]!.id]),
    ).toThrow('unavailable');
    now += 300001;
    expect(() =>
      service.select('alice', result.id, [result.sources[0]!.id]),
    ).toThrow('expired');
  }
  expect(calls[0]!.headers.get('x-api-key')).toBe('fixture-search-key');
  expect(calls[0]!.headers.has('x-subscription-token')).toBe(false);
  expect(calls[1]!.headers.get('x-subscription-token')).toBe(
    'fixture-search-key',
  );
  expect(calls[1]!.headers.has('x-api-key')).toBe(false);
});
it('bounds excerpts and filters unsafe/duplicate URLs with explicit partial-result metadata', async () => {
  const service = new WebSearchService(config, async () =>
    Response.json({
      results: [
        { url: 'javascript:alert(1)', excerpts: ['bad'] },
        { url: 'https://user:secret@example.com', excerpts: ['bad'] },
        {
          url: 'https://example.com',
          title: 'a'.repeat(400),
          excerpts: ['x'.repeat(2000)],
        },
        { url: 'https://example.com/', excerpts: ['duplicate'] },
      ],
    }),
  );
  const result = await service.search(
    'alice',
    'parallel',
    'bounded sources',
    new AbortController().signal,
  );
  expect(result.limited).toBe(true);
  expect(result.sources).toHaveLength(1);
  expect(result.sources[0]!.excerpt).toHaveLength(1800);
  expect(result.sources[0]!.title).toHaveLength(300);
  expect(result.sources[0]!.truncated).toBe(true);
});
it.each([401, 403, 429, 503])(
  'redacts upstream HTTP %s and never falls back',
  async (status) => {
    let calls = 0;
    const service = new WebSearchService(config, async () => {
      calls++;
      return new Response('secret raw error', { status });
    });
    await expect(
      service.search('alice', 'parallel', 'test', new AbortController().signal),
    ).rejects.not.toThrow('secret');
    expect(calls).toBe(1);
  },
);
it('rejects malformed/oversized responses and disabled retention without returning source data', async () => {
  for (const response of [
    new Response('invalid'),
    new Response('x'.repeat(256001)),
    Response.json({ unrelated: [] }),
  ]) {
    const service = new WebSearchService(config, async () => response);
    await expect(
      service.search('alice', 'parallel', 'test', new AbortController().signal),
    ).rejects.toThrow(/invalid|size limit/);
  }
  let called = false;
  const service = new WebSearchService(
    { ...config, retentionConfirmed: false },
    async () => {
      called = true;
      return Response.json({});
    },
  );
  await expect(
    service.search('alice', 'parallel', 'test', new AbortController().signal),
  ).rejects.toThrow('storage rights');
  expect(called).toBe(false);
});
it('limits concurrent searches and aborts without attaching results', async () => {
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const service = new WebSearchService(
    config,
    async (_input, init) =>
      new Promise((_resolve, reject) => {
        entered();
        init!.signal!.addEventListener(
          'abort',
          () => reject(new Error('aborted')),
          { once: true },
        );
      }),
  );
  const abort = new AbortController();
  const pending = service.search('alice', 'parallel', 'test', abort.signal);
  await started;
  await expect(
    service.search('alice', 'brave', 'test', new AbortController().signal),
  ).rejects.toThrow('already active');
  abort.abort();
  await expect(pending).rejects.toThrow('cancelled');
});
it('enforces per-account rate limits without affecting another account', async () => {
  const service = new WebSearchService(config, async () =>
    Response.json({ results: [] }),
  );
  for (let i = 0; i < 20; i++)
    await service.search(
      'alice',
      'parallel',
      'test',
      new AbortController().signal,
    );
  await expect(
    service.search('alice', 'parallel', 'test', new AbortController().signal),
  ).rejects.toThrow('rate limit');
  expect(
    (
      await service.search(
        'bob',
        'parallel',
        'test',
        new AbortController().signal,
      )
    ).sources,
  ).toEqual([]);
});
