import { Hono } from 'hono';
import { z } from 'zod';

export function createWebSearchFixture() {
  const app = new Hono();
  const requests: { provider: string; query: string; method: string }[] = [];
  app.get('/requests', (c) => c.json(requests));
  app.post('/parallel/extract', async (c) => {
    if (c.req.header('x-api-key') !== 'fixture-search-key')
      return c.json({ error: 'bad key' }, 401);
    const parsed = z
      .object({
        urls: z.literal('https://example.com/').array().length(1),
        max_chars_total: z.literal(1800),
        advanced_settings: z
          .object({
            excerpt_settings: z
              .object({ max_chars_per_result: z.literal(1800) })
              .strict(),
            full_content: z.literal(false),
            fetch_policy: z
              .object({
                timeout_seconds: z.literal(10),
                disable_cache_fallback: z.literal(true),
              })
              .strict(),
          })
          .strict(),
      })
      .strict()
      .safeParse(await c.req.json());
    if (!parsed.success)
      return c.json({ error: 'bad extraction signature' }, 400);
    requests.push({
      provider: 'parallel-extract',
      query: parsed.data.urls[0]!,
      method: c.req.method,
    });
    return c.json({
      extract_id: 'fixture-extract',
      results: [
        {
          url: 'https://example.com/',
          title: 'URL reading fixture',
          excerpts: ['URL reading fixture budget 91 code URL_ORCHID'],
        },
      ],
      errors: [],
    });
  });
  app.post('/parallel', async (c) => {
    if (c.req.header('x-api-key') !== 'fixture-search-key')
      return c.json({ error: 'bad key' }, 401);
    const parsed = z
      .object({
        search_queries: z.string().array().length(1),
        mode: z.literal('basic'),
        max_chars_total: z.literal(9000),
        advanced_settings: z.object({ max_results: z.literal(5) }).strict(),
      })
      .strict()
      .safeParse(await c.req.json());
    if (!parsed.success)
      return c.json({ error: 'bad Parallel signature' }, 400);
    const query = parsed.data.search_queries[0]!;
    requests.push({ provider: 'parallel', query, method: c.req.method });
    if (query.includes('[fail]'))
      return c.json(
        { error: 'private upstream error fixture-search-key' },
        503,
      );
    return c.json({
      search_id: 'provider-search',
      session_id: 'provider-session',
      results: query.includes('[empty]')
        ? []
        : [
            {
              url: 'https://example.com/orbits',
              title: 'Parallel orbital source',
              publish_date: null,
              excerpts: [
                `Parallel evidence for ${query}: the orbital period is 365 days.`,
              ],
            },
          ],
    });
  });
  app.get('/brave', (c) => {
    if (c.req.header('X-Subscription-Token') !== 'fixture-search-key')
      return c.json({ error: 'bad key' }, 401);
    if (
      c.req.query('maximum_number_of_urls') !== '5' ||
      c.req.query('count') !== '5' ||
      c.req.query('maximum_number_of_tokens') !== '2048'
    )
      return c.json({ error: 'bad Brave signature' }, 400);
    const query = c.req.query('q') ?? '';
    requests.push({ provider: 'brave', query, method: c.req.method });
    if (query.includes('[fail]'))
      return c.json(
        { error: 'private upstream error fixture-search-key' },
        429,
      );
    return c.json({
      grounding: {
        generic: query.includes('[empty]')
          ? []
          : [
              {
                url: 'https://example.com/orbits',
                title: 'Brave orbital source',
                snippets: [
                  `Brave evidence for ${query}: the orbital period is 365 days.`,
                ],
              },
            ],
      },
    });
  });
  return { app, requests };
}
