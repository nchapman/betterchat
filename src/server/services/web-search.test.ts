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

const extractionConfig = {
  ...config,
  extractionEgressConfirmed: true,
  extractParallelUrl: 'http://fixture/parallel/extract',
};
const checker = async (url: string) => ({
  requestedUrl: url,
  finalUrl: 'https://example.com/',
  checkedUrls: [url, 'https://example.com/'],
});
it('uses only the preflight final URL with the exact extraction signature and preserves scoped frozen provenance', async () => {
  let now = Date.now();
  const fixture = createWebSearchFixture();
  const service = new WebSearchService(
    extractionConfig,
    async (url, init) => {
      expect(String(url)).toBe(extractionConfig.extractParallelUrl);
      expect(init?.redirect).toBe('error');
      expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
        accept: 'application/json',
        'content-type': 'application/json',
        'x-api-key': 'fixture-search-key',
      });
      return fixture.app.request(String(url), init);
    },
    () => now,
    checker,
  );
  const result = await service.extract(
    'alice',
    'https://example.com/start',
    new AbortController().signal,
  );
  expect(result.extraction).toEqual({
    requestedUrl: 'https://example.com/start',
    checkedUrls: ['https://example.com/start', 'https://example.com/'],
  });
  expect(result.sources[0]!.excerpt).toContain('URL_ORCHID');
  const selected = service.select('alice', result.id, [result.sources[0]!.id]);
  result.extraction!.checkedUrls.length = 0;
  expect(service.select('alice', result.id, [result.sources[0]!.id])).toEqual(
    selected,
  );
  expect(() => service.select('bob', result.id, ['not-an-id'])).toThrow(
    'unavailable',
  );
  now += 300001;
  expect(() =>
    service.select('alice', result.id, [result.sources[0]!.id]),
  ).toThrow('expired');
});
it.each([
  { ...config },
  { ...extractionConfig, parallelKey: undefined },
  { ...extractionConfig, retentionConfirmed: false },
])(
  'keeps extraction unavailable without all acknowledgements and Parallel',
  async (settings) => {
    const service = new WebSearchService(
      settings,
      async () => {
        throw new Error('must not call');
      },
      Date.now,
      checker,
    );
    expect(service.capabilities().urlReading).toBe(false);
    await expect(
      service.extract(
        'alice',
        'https://example.com/',
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ status: 503 });
  },
);
it.each([
  { results: [], errors: [] },
  {
    results: [{ url: 'https://evil.example/', excerpts: ['bad'] }],
    errors: [],
  },
  { results: [{ url: 'https://example.com/', excerpts: [''] }], errors: [] },
  {
    results: [{ url: 'https://example.com/', excerpts: ['ok'] }],
    errors: ['partial'],
  },
  {
    results: Array.from({ length: 21 }, () => ({
      url: 'https://example.com/',
      excerpts: ['ok'],
    })),
    errors: [],
  },
])(
  'rejects failed, empty, duplicate or unexpected extraction results',
  async (body) => {
    let calls = 0;
    const service = new WebSearchService(
      extractionConfig,
      async () => {
        calls++;
        return Response.json({ extract_id: 'id', ...body });
      },
      Date.now,
      checker,
    );
    await expect(
      service.extract(
        'alice',
        'https://example.com/',
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ status: 502 });
    expect(calls).toBe(1);
  },
);
it('shares rate limits between URL reading and search', async () => {
  const fixture = createWebSearchFixture();
  const service = new WebSearchService(
    extractionConfig,
    async (url, init) => fixture.app.request(String(url), init),
    Date.now,
    checker,
  );
  for (let i = 0; i < 20; i++)
    await service.extract(
      'alice',
      'https://example.com/',
      new AbortController().signal,
    );
  await expect(
    service.search('alice', 'brave', 'query', new AbortController().signal),
  ).rejects.toMatchObject({ status: 429 });
});

it.each([401, 403, 429, 503, 'invalid', 'oversized'] as const)(
  'does not fall back after extraction response %s',
  async (kind) => {
    let calls = 0;
    const service = new WebSearchService(
      extractionConfig,
      async () => {
        calls++;
        if (typeof kind === 'number')
          return new Response('secret provider error', { status: kind });
        return new Response(
          kind === 'oversized' ? 'x'.repeat(256001) : 'not json',
        );
      },
      Date.now,
      checker,
    );
    await expect(
      service.extract(
        'alice',
        'https://example.com/',
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ status: kind === 429 ? 429 : 502 });
    expect(calls).toBe(1);
  },
);
it('bounds extraction excerpts and labels dropped text', async () => {
  const service = new WebSearchService(
    extractionConfig,
    async () =>
      Response.json({
        extract_id: 'id',
        results: [
          {
            url: 'https://example.com/',
            title: 't'.repeat(301),
            excerpts: ['x'.repeat(2000)],
          },
        ],
        errors: [],
      }),
    Date.now,
    checker,
  );
  const result = await service.extract(
    'alice',
    'https://example.com/',
    new AbortController().signal,
  );
  expect(result.limited).toBe(true);
  expect(result.sources[0]!.excerpt).toHaveLength(1800);
  expect(result.sources[0]!.title).toHaveLength(300);
  expect(result.sources[0]!.truncated).toBe(true);
});
it('holds shared concurrency during preflight and rechecks cancellation before contacting the provider', async () => {
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const service = new WebSearchService(
    extractionConfig,
    async () => {
      calls++;
      return Response.json({ results: [] });
    },
    Date.now,
    async (url) => {
      entered();
      await waiting;
      return checker(url);
    },
  );
  const abort = new AbortController();
  const pending = service.extract(
    'alice',
    'https://example.com/',
    abort.signal,
  );
  await started;
  await expect(
    service.search('alice', 'brave', 'test', new AbortController().signal),
  ).rejects.toMatchObject({ status: 429 });
  abort.abort();
  release();
  await expect(pending).rejects.toMatchObject({ status: 504 });
  expect(calls).toBe(0);
  await service
    .search('alice', 'brave', 'test', new AbortController().signal)
    .catch(() => {});
  expect(calls).toBe(1);
});
