import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../src/server/app.js';
import { FAKE_API_KEY, startFakeOpenAI } from '../fixtures/fake-openai.js';

const ORIGIN = 'http://localhost';

type RequestOptions = Omit<RequestInit, 'body'> & {
  json?: unknown;
  body?: BodyInit;
};

/**
 * A real app on a temporary data directory, talking to the fake model
 * server. `fetcher` stands in for outbound calls such as web search.
 */
export async function startTestServer(
  options: { fetcher?: typeof fetch } = {},
) {
  const dataDir = await mkdtemp(join(tmpdir(), 'betterchat-test-'));
  const fake = await startFakeOpenAI();
  const instance = createApp({
    dataDir,
    secureCookies: false,
    modelsDevEnabled: false,
    ...(options.fetcher ? { fetcher: options.fetcher } : {}),
  });

  /** A browser-like client with its own cookie jar. */
  function client() {
    let cookie = '';
    async function request(path: string, init: RequestOptions = {}) {
      const headers = new Headers(init.headers);
      if (!headers.has('Origin')) headers.set('Origin', ORIGIN);
      if (cookie) headers.set('Cookie', cookie);
      let body = init.body;
      if (init.json !== undefined) {
        headers.set('Content-Type', 'application/json');
        body = JSON.stringify(init.json);
      }
      const response = await instance.app.request(`${ORIGIN}${path}`, {
        ...init,
        headers,
        body,
      });
      const setCookie = response.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0]!;
      return response;
    }
    async function json<T = unknown>(path: string, init: RequestOptions = {}) {
      const response = await request(path, init);
      if (!response.ok)
        throw new Error(
          `${init.method ?? 'GET'} ${path} → ${response.status}: ${await response.text()}`,
        );
      if (response.status === 204) return undefined as T;
      return (await response.json()) as T;
    }
    return { request, json };
  }

  const owner = client();

  /** A request that sends exactly the headers given — no automatic Origin or
   * cookie — for exercising CORS and bearer-token paths. */
  function raw(
    path: string,
    init: {
      method?: string;
      headers?: Record<string, string>;
      json?: unknown;
    } = {},
  ) {
    const headers = new Headers(init.headers);
    let body: BodyInit | undefined;
    if (init.json !== undefined) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(init.json);
    }
    return instance.app.request(`${ORIGIN}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body,
    });
  }

  return {
    dataDir,
    fake,
    owner,
    client,
    raw,
    /** Creates the owner account and signs the owner client in. */
    async setup() {
      await owner.json('/api/setup', {
        method: 'POST',
        json: {
          username: 'owner',
          displayName: 'Owner',
          password: 'password123',
        },
      });
    },
    /** Adds the fake model server as a provider and returns its id. */
    async addProvider() {
      const provider = await owner.json<{ id: string }>('/api/providers', {
        method: 'POST',
        json: { name: 'Fake', baseUrl: fake.baseUrl, apiKey: FAKE_API_KEY },
      });
      return provider.id;
    },
    /** Creates a member account and returns a client signed in as them. */
    async addMember(username: string) {
      await owner.json('/api/members', {
        method: 'POST',
        json: { username, displayName: username, password: 'password123' },
      });
      const member = client();
      await member.json('/api/login', {
        method: 'POST',
        json: { username, password: 'password123' },
      });
      return member;
    },
    async close() {
      await instance.close();
      await fake.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

export type TestServer = Awaited<ReturnType<typeof startTestServer>>;

/** Parses the JSON events of an AI SDK UI message stream response. */
export async function readEvents(response: Response) {
  const text = await response.text();
  return text
    .split('\n')
    .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
    .map(
      (line) =>
        JSON.parse(line.slice(6)) as { type: string; [key: string]: unknown },
    );
}

/** The streamed text of a reply. */
export function streamedText(
  events: { type: string; [key: string]: unknown }[],
) {
  return events
    .filter((event) => event.type === 'text-delta')
    .map((event) => event.delta as string)
    .join('');
}
