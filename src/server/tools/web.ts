import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { WebSearchConfig } from '../settings/settings.js';

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

const MAX_RESULTS = 6;
const MAX_PAGE_CHARACTERS = 20_000;

/** Web search and page reading tools for the model. */
export function createWebTools(
  config: WebSearchConfig,
  fetcher: typeof fetch = fetch,
): ToolSet {
  return {
    web_search: tool({
      description:
        'Search the web for current information. Returns titles, URLs, and snippets.',
      inputSchema: z.object({
        query: z.string().min(1).describe('The search query'),
      }),
      execute: async ({ query }, { abortSignal }) => ({
        results: await search(config, query, fetcher, abortSignal),
      }),
    }),
    read_url: tool({
      description:
        'Read the text content of a web page. Use for URLs from search results or the user.',
      inputSchema: z.object({ url: z.url({ protocol: /^https?$/ }) }),
      execute: async ({ url }, { abortSignal }) =>
        readPage(url, fetcher, abortSignal),
    }),
  };
}

async function search(
  config: WebSearchConfig,
  query: string,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<SearchResult[]> {
  const timeout = AbortSignal.timeout(20_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  if (config.provider === 'brave') {
    const url = new URL('https://api.search.brave.com/res/v1/web/search');
    url.searchParams.set('q', query);
    url.searchParams.set('count', String(MAX_RESULTS));
    const body = await requestJson<{
      web?: {
        results?: { title: string; url: string; description?: string }[];
      };
    }>(fetcher, url, {
      headers: {
        'X-Subscription-Token': config.apiKey,
        Accept: 'application/json',
      },
      signal: combined,
    });
    return (body.web?.results ?? []).slice(0, MAX_RESULTS).map((result) => ({
      title: stripTags(result.title),
      url: result.url,
      snippet: stripTags(result.description ?? ''),
    }));
  }
  if (config.provider === 'parallel') {
    const body = await requestJson<{
      results?: { title?: string | null; url: string; excerpts?: string[] }[];
    }>(fetcher, 'https://api.parallel.ai/v1/search', {
      method: 'POST',
      headers: {
        'x-api-key': config.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        search_queries: [query],
        mode: 'basic',
        max_chars_total: 12_000,
        advanced_settings: { max_results: MAX_RESULTS },
      }),
      signal: combined,
    });
    return (body.results ?? []).map((result) => ({
      title: result.title ?? result.url,
      url: result.url,
      snippet: (result.excerpts ?? []).join('\n'),
    }));
  }
  throw new Error('Web search is not configured.');
}

async function requestJson<T>(
  fetcher: typeof fetch,
  url: string | URL,
  init: RequestInit,
): Promise<T> {
  const response = await fetcher(url, init);
  if (!response.ok)
    throw new Error(`The search provider answered ${response.status}.`);
  return (await response.json()) as T;
}

/** Fetches a public web page and returns its readable text. */
export async function readPage(
  url: string,
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
) {
  if (isPrivateHost(new URL(url).hostname))
    throw new Error('Private network addresses cannot be read.');
  const timeout = AbortSignal.timeout(20_000);
  const response = await fetcher(url, {
    headers: { 'User-Agent': 'BetterChat/1.0 (+https://github.com)' },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error(`The page answered ${response.status}.`);
  const type = response.headers.get('content-type') ?? '';
  const body = await response.text();
  const text = type.includes('html') ? htmlToText(body) : body;
  return {
    url: response.url || url,
    title: type.includes('html') ? htmlTitle(body) : '',
    text: text.slice(0, MAX_PAGE_CHARACTERS),
    truncated: text.length > MAX_PAGE_CHARACTERS,
  };
}

/** Rejects obvious local addresses so the model cannot browse the LAN. */
export function isPrivateHost(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^(127|10|0)\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host === '::1' ||
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    /^fe80:/.test(host)
  );
}

function htmlTitle(html: string) {
  return decodeEntities(
    html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? '',
  ).trim();
}

export function htmlToText(html: string) {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<\/(p|div|section|article|li|tr|h[1-6])>|<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripTags(text: string) {
  return decodeEntities(text.replace(/<[^>]+>/g, ''));
}

function decodeEntities(text: string) {
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
  };
  return text.replace(/&(#x?[0-9a-f]+|\w+);/gi, (entity, code: string) => {
    if (code.startsWith('#x'))
      return String.fromCodePoint(parseInt(code.slice(2), 16));
    if (code.startsWith('#'))
      return String.fromCodePoint(Number(code.slice(1)));
    return named[code.toLowerCase()] ?? entity;
  });
}
