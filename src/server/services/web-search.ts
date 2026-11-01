import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  sourceUrlSchema,
  webContextSchema,
  type WebContext,
  type SearchProvider,
} from '../../shared/web-search.js';

export class WebSearchError extends Error {
  constructor(
    public readonly status: 400 | 404 | 409 | 429 | 502 | 503 | 504,
    message: string,
  ) {
    super(message);
  }
}
type Config = {
  parallelKey?: string | undefined;
  braveKey?: string | undefined;
  retentionConfirmed: boolean;
  parallelUrl?: string | undefined;
  braveUrl?: string | undefined;
};
const rawSource = z.object({
  url: z.string(),
  title: z.string().nullish(),
  excerpts: z.string().array().optional(),
  snippets: z.string().array().optional(),
});
const parallelResponse = z.object({ results: rawSource.array().max(100) });
const braveResponse = z.object({
  grounding: z.object({ generic: rawSource.array().max(100).nullish() }),
});
export class WebSearchService {
  private active = new Set<string>();
  private rate = new Map<string, { start: number; count: number }>();
  private receipts = new Map<
    string,
    { ownerId: string; expires: number; result: WebContext }
  >();
  constructor(
    private config: Config,
    private fetcher: typeof fetch = fetch,
    private now: () => number = Date.now,
  ) {}
  capabilities() {
    return {
      parallel:
        Boolean(this.config.parallelKey) && this.config.retentionConfirmed,
      brave: Boolean(this.config.braveKey) && this.config.retentionConfirmed,
      retentionConfirmed: this.config.retentionConfirmed,
      urlReading: false as const,
    };
  }
  private prune() {
    for (const [id, receipt] of this.receipts)
      if (receipt.expires <= this.now()) this.receipts.delete(id);
    for (const [owner, rate] of this.rate)
      if (rate.start + 60_000 <= this.now()) this.rate.delete(owner);
  }
  select(ownerId: string, id: string, sourceIds: string[]): WebContext {
    this.prune();
    const receipt = this.receipts.get(id);
    if (!receipt || receipt.ownerId !== ownerId)
      throw new WebSearchError(
        404,
        'Search preview unavailable or expired. Search again before selecting sources.',
      );
    if (
      !sourceIds.length ||
      sourceIds.some(
        (id) => !receipt.result.sources.some((source) => source.id === id),
      )
    )
      throw new WebSearchError(400, 'Choose sources from this search preview.');
    return structuredClone({
      ...receipt.result,
      sources: receipt.result.sources.filter((source) =>
        sourceIds.includes(source.id),
      ),
    });
  }
  async search(
    ownerId: string,
    provider: SearchProvider,
    query: string,
    callerSignal: AbortSignal,
  ): Promise<WebContext> {
    if (!this.capabilities()[provider])
      throw new WebSearchError(
        503,
        'This search provider is unavailable. The operator must configure credentials and confirm result-storage rights.',
      );
    this.prune();
    if (this.active.has(ownerId) || this.active.size >= 4)
      throw new WebSearchError(
        429,
        'A search is already active or the server search limit is reached.',
      );
    const rate = this.rate.get(ownerId) ?? { start: this.now(), count: 0 };
    if (rate.count >= 20 || (!this.rate.has(ownerId) && this.rate.size >= 1000))
      throw new WebSearchError(
        429,
        'Search rate limit reached. Try again in a minute.',
      );
    rate.count++;
    this.rate.set(ownerId, rate);
    this.active.add(ownerId);
    const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(20_000)]);
    try {
      const url = new URL(
        provider === 'parallel'
          ? (this.config.parallelUrl ?? 'https://api.parallel.ai/v1/search')
          : (this.config.braveUrl ??
              'https://api.search.brave.com/res/v1/llm/context'),
      );
      if (provider === 'brave') {
        url.searchParams.set('q', query);
        url.searchParams.set('count', '5');
        url.searchParams.set('maximum_number_of_urls', '5');
        url.searchParams.set('maximum_number_of_tokens', '2048');
      }
      const response = await this.fetcher(url, {
        method: provider === 'parallel' ? 'POST' : 'GET',
        signal,
        redirect: 'error',
        headers:
          provider === 'parallel'
            ? {
                'x-api-key': this.config.parallelKey!,
                'Content-Type': 'application/json',
                Accept: 'application/json',
              }
            : {
                'X-Subscription-Token': this.config.braveKey!,
                Accept: 'application/json',
              },
        ...(provider === 'parallel'
          ? {
              body: JSON.stringify({
                search_queries: [query],
                mode: 'basic',
                max_chars_total: 9000,
                advanced_settings: { max_results: 5 },
              }),
            }
          : {}),
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        if (response.status === 429)
          throw new WebSearchError(
            429,
            'The selected search provider rate limit was reached. No fallback was attempted.',
          );
        if (response.status === 401 || response.status === 403)
          throw new WebSearchError(
            502,
            'The selected search provider rejected its credentials or plan. Ask the operator to check configuration.',
          );
        throw new WebSearchError(
          502,
          'The selected search provider is unavailable. No fallback was attempted.',
        );
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          signal.throwIfAborted();
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 256_000)
            throw new WebSearchError(
              502,
              'Search response exceeded the size limit.',
            );
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      signal.throwIfAborted();
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const items =
        provider === 'parallel'
          ? parallelResponse.parse(body).results
          : (braveResponse.parse(body).grounding.generic ?? []);
      const sources: WebContext['sources'] = [];
      const urls = new Set<string>();
      let limited = items.length > 5;
      for (const item of items) {
        if (sources.length === 5) break;
        const parsed = sourceUrlSchema.safeParse(item.url);
        if (!parsed.success) {
          limited = true;
          continue;
        }
        const url = new URL(parsed.data).href;
        if (urls.has(url)) {
          limited = true;
          continue;
        }
        urls.add(url);
        const text =
          (provider === 'parallel' ? item.excerpts : item.snippets)?.join(
            '\n\n',
          ) ?? '';
        const title = item.title || url;
        sources.push({
          id: randomUUID(),
          url,
          title: title.slice(0, 300),
          excerpt: text.slice(0, 1800),
          truncated: text.length > 1800 || title.length > 300,
        });
      }
      limited ||= sources.some((source) => source.truncated);
      const result = webContextSchema.parse({
        id: randomUUID(),
        provider,
        query,
        searchedAt: new Date(this.now()).toISOString(),
        sources,
        limited,
      });
      if (this.receipts.size >= 200)
        this.receipts.delete(this.receipts.keys().next().value!);
      this.receipts.set(result.id, {
        ownerId,
        expires: this.now() + 300_000,
        result,
      });
      return structuredClone(result);
    } catch (cause) {
      if (signal.aborted)
        throw new WebSearchError(
          504,
          'Search cancelled or timed out. No sources were attached.',
        );
      if (cause instanceof WebSearchError) throw cause;
      throw new WebSearchError(
        502,
        'Search failed or returned an invalid response. No fallback was attempted.',
      );
    } finally {
      this.active.delete(ownerId);
    }
  }
}
