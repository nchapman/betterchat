import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { WebSearchConfig } from '../settings/settings.js';

/**
 * A Brave LLM Context result: a title, a URL, the page content chunks Brave
 * extracted for the query, and an optional publish date from the sources
 * metadata.
 */
export interface BraveSearchResult {
  title: string;
  url: string;
  publishDate?: string;
  snippets: string[];
}

/**
 * A Parallel result: long markdown excerpts and a publish date, kept as the
 * API produces them instead of being flattened into a snippet.
 */
export interface ParallelSearchResult {
  title: string;
  url: string;
  publishDate?: string;
  excerpts: string[];
}

const MAX_RESULTS = 6;
const MAX_PAGE_CHARACTERS = 20_000;
/** Token budget for the content Brave extracts into a search result. */
const MAX_CONTEXT_TOKENS = 4096;

/**
 * Web search and page reading tools for the model. The search tool keeps one
 * name so chat history survives switching providers, but each provider gets
 * the inputs it accepts and the output it produces rather than a shared
 * normalized shape.
 */
export function createWebTools(
  config: WebSearchConfig,
  fetcher: typeof fetch = fetch,
): ToolSet {
  const readUrl = tool({
    description:
      'Read the text content of a web page. Use for URLs from search results or the user.',
    inputSchema: z.object({ url: z.url({ protocol: /^https?$/ }) }),
    execute: async ({ url }, { abortSignal }) =>
      readPage(url, fetcher, abortSignal),
  });
  switch (config.provider) {
    case 'brave':
      return {
        web_search: braveSearchTool(config, fetcher),
        read_url: readUrl,
      };
    case 'parallel':
      return {
        web_search: parallelSearchTool(config, fetcher),
        read_url: readUrl,
      };
    default:
      throw new Error('Web search is not configured.');
  }
}

function braveSearchTool(config: WebSearchConfig, fetcher: typeof fetch) {
  return tool({
    description:
      'Search the web with Brave. Returns titles, URLs, and the content ' +
      'Brave extracted from the most relevant pages — often enough to ' +
      'answer without read_url. Optionally limit results by page age.',
    inputSchema: z.object({
      query: z.string().min(1).describe('The search query'),
      freshness: z
        .enum(['pd', 'pw', 'pm', 'py'])
        .optional()
        .describe(
          'Only return recent pages: pd (24 hours), pw (7 days), ' +
            'pm (31 days), py (1 year)',
        ),
    }),
    execute: async ({ query, freshness }, { abortSignal }) => ({
      results: await searchBrave(
        config,
        query,
        freshness,
        fetcher,
        abortSignal,
      ),
    }),
  });
}

async function searchBrave(
  config: WebSearchConfig,
  query: string,
  freshness: string | undefined,
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<BraveSearchResult[]> {
  const url = new URL('https://api.search.brave.com/res/v1/llm/context');
  url.searchParams.set('q', query);
  url.searchParams.set('maximum_number_of_tokens', String(MAX_CONTEXT_TOKENS));
  if (freshness) url.searchParams.set('freshness', freshness);
  const body = await requestJson<{
    grounding?: {
      generic?: { url: string; title?: string; snippets?: string[] }[];
    };
    sources?: Record<string, { age?: string[] }>;
  }>(fetcher, url, {
    headers: {
      'X-Subscription-Token': config.apiKey,
      Accept: 'application/json',
    },
    signal: withTimeout(signal),
  });
  return (body.grounding?.generic ?? []).map((result) => {
    // The sources metadata lists a page date in four fixed positions;
    // the second is always YYYY-MM-DD.
    const age = body.sources?.[result.url]?.age;
    return {
      title: stripTags(result.title ?? result.url),
      url: result.url,
      ...(age?.[1] ? { publishDate: age[1] } : {}),
      snippets: result.snippets ?? [],
    };
  });
}

function parallelSearchTool(config: WebSearchConfig, fetcher: typeof fetch) {
  return tool({
    description:
      'Search the web with Parallel. State the research goal in the ' +
      'objective — a self-contained sentence with context and any ' +
      'freshness or source requirements — and give two or three diverse ' +
      'short keyword queries; all run in one call. Returns titles, URLs, ' +
      'publish dates, and markdown excerpts per result — the excerpts are ' +
      'often enough to answer without read_url.',
    inputSchema: z.object({
      objective: z
        .string()
        .min(1)
        .max(5000)
        .describe(
          'What the user is trying to learn: a self-contained sentence or ' +
            'two with the context, freshness, and source requirements of ' +
            'the research goal',
        ),
      queries: z
        .array(z.string().min(1).max(200))
        .min(1)
        .max(5)
        .describe(
          'Two or three diverse keyword queries, 3-6 words each; vary ' +
            'entity names, synonyms, and angles. Never write sentences.',
        ),
    }),
    execute: async ({ objective, queries }, { abortSignal }) => ({
      results: await searchParallel(
        config,
        objective,
        queries,
        fetcher,
        abortSignal,
      ),
    }),
  });
}

async function searchParallel(
  config: WebSearchConfig,
  objective: string,
  queries: string[],
  fetcher: typeof fetch,
  signal?: AbortSignal,
): Promise<ParallelSearchResult[]> {
  const body = await requestJson<{
    results?: {
      title?: string | null;
      url: string;
      publish_date?: string | null;
      excerpts?: string[];
    }[];
  }>(fetcher, 'https://api.parallel.ai/v1/search', {
    method: 'POST',
    headers: {
      'x-api-key': config.apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      objective,
      search_queries: queries,
      mode: 'basic',
      max_chars_total: 12_000,
      advanced_settings: { max_results: MAX_RESULTS },
    }),
    signal: withTimeout(signal),
  });
  return (body.results ?? []).map((result) => ({
    title: result.title ?? result.url,
    url: result.url,
    ...(result.publish_date ? { publishDate: result.publish_date } : {}),
    excerpts: result.excerpts ?? [],
  }));
}

/** Caps a request at 20s, keeping any caller-supplied abort signal. */
function withTimeout(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(20_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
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
