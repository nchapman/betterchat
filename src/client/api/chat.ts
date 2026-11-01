import { API_PATH, apiErrorSchema } from '../../shared/api';
import {
  conversationSchema,
  type ChatCommand,
  type Conversation,
} from '../../shared/chat';
import { normalizeServerUrl } from './client';

export class ChatApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function createChatClient(
  serverUrl: string,
  token: string,
  fetcher: typeof fetch = globalThis.fetch,
) {
  const base = `${normalizeServerUrl(serverUrl)}${API_PATH}/spike/conversations`;
  async function request(
    path: string,
    init: RequestInit,
    signal: AbortSignal,
    streaming = false,
  ) {
    const response = await fetcher(`${base}${path}`, {
      ...init,
      credentials: 'omit',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: streaming ? 'text/event-stream' : 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(streaming ? 150_000 : 10_000),
      ]),
    });
    if (!response.ok) {
      const parsed = apiErrorSchema.safeParse(
        await response.json().catch(() => null),
      );
      throw new ChatApiError(
        response.status,
        parsed.success
          ? parsed.data.error.message
          : `Server returned HTTP ${response.status}.`,
      );
    }
    return response;
  }
  async function json(path: string, init: RequestInit, signal: AbortSignal) {
    const response = await request(path, init, signal);
    return conversationSchema.parse(await response.json());
  }
  return {
    create: (signal: AbortSignal) => json('', { method: 'POST' }, signal),
    get: (id: string, signal: AbortSignal) =>
      json(`/${encodeURIComponent(id)}`, {}, signal),
    command: (id: string, command: ChatCommand, signal: AbortSignal) =>
      json(
        `/${encodeURIComponent(id)}/commands`,
        { method: 'POST', body: JSON.stringify(command) },
        signal,
      ),
    stop: (id: string, runId: string, signal: AbortSignal) =>
      json(
        `/${encodeURIComponent(id)}/stop`,
        { method: 'POST', body: JSON.stringify({ runId }) },
        signal,
      ),
    async watch(
      id: string,
      signal: AbortSignal,
      onSnapshot: (state: Conversation) => void,
    ) {
      const response = await request(
        `/${encodeURIComponent(id)}/events`,
        {},
        signal,
        true,
      );
      if (
        !response.headers.get('content-type')?.includes('text/event-stream') ||
        !response.body
      )
        throw new Error('Server did not return an event stream.');
      await readSnapshots(response.body, onSnapshot, signal);
    },
  };
}

export async function readSnapshots(
  body: ReadableStream<Uint8Array>,
  onSnapshot: (state: Conversation) => void,
  signal: AbortSignal,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 2_000_000)
        throw new Error('Server event exceeded the size limit.');
      let end: number;
      // Our server emits one JSON data line per SSE frame, using LF delimiters.
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = frame.split('\n').find((line) => line.startsWith('data:'));
        if (data && !signal.aborted)
          onSnapshot(
            conversationSchema.parse(JSON.parse(data.slice(5).trimStart())),
          );
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
