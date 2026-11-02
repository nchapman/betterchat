import { z } from 'zod';
import { API_PATH, apiErrorSchema } from '../../shared/api';
import {
  conversationSchema,
  type ChatCommand,
  type Conversation,
} from '../../shared/chat';
import { normalizeServerUrl } from './client';
import {
  modelToolDefinitionSchema,
  toolPolicyUpdateSchema,
  toolApprovalSchema,
  type ToolPolicy,
} from '../../shared/model-tools';
import { modelCatalogSchema } from '../../shared/models';
import {
  historySearchResultSchema,
  historyPageSchema,
  type HistoryUpdate,
} from '../../shared/history';
import {
  providerSummarySchema,
  type ProviderInput,
} from '../../shared/providers';

import { projectSchema, type ProjectInput } from '../../shared/projects';

import { importResultSchema, type ImportRequest } from '../../shared/backup';

import {
  preferencesSchema,
  contextPreviewSchema,
  type Preferences,
  type ContextUpdate,
} from '../../shared/context';

import {
  webContextSchema,
  webExtractInputSchema,
  webCapabilitiesSchema,
  type SearchProvider,
} from '../../shared/web-search';

import {
  documentSchema,
  documentContextSchema,
  type DocumentQuery,
} from '../../shared/documents';

import {
  mcpConnectionSchema,
  mcpCatalogSchema,
  mcpExecutionSchema,
  type McpConnectionInput,
  type McpExecutionInput,
} from '../../shared/mcp';

export class ChatApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type AccountChatAuth = { csrfToken: string; sessionToken?: string };

function createClient(
  serverUrl: string,
  route: 'spike' | 'chat',
  authorization: string,
  csrfToken: string | undefined,
  credentials: RequestCredentials,
  fetcher: typeof fetch,
) {
  const base = `${normalizeServerUrl(serverUrl)}${API_PATH}/${route}`;
  async function request(
    path: string,
    init: RequestInit,
    signal: AbortSignal,
    streaming = false,
    resource = 'conversations',
    timeoutMs = streaming ? 150_000 : 10_000,
  ) {
    const method = (init.method ?? 'GET').toUpperCase();
    const response = await fetcher(`${base}/${resource}${path}`, {
      ...init,
      credentials,
      redirect: 'error',
      headers: {
        ...(authorization ? { Authorization: authorization } : {}),
        ...(method !== 'GET' && csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
        Accept: streaming ? 'text/event-stream' : 'application/json',
        ...(init.body && !(init.body instanceof FormData)
          ? { 'Content-Type': 'application/json' }
          : {}),
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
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
  async function json(
    path: string,
    init: RequestInit,
    signal: AbortSignal,
    timeoutMs = 10_000,
  ) {
    const response = await request(
      path,
      init,
      signal,
      false,
      'conversations',
      timeoutMs,
    );
    return conversationSchema.parse(await response.json());
  }
  const oauthStatus = z
    .object({
      authorized: z.boolean(),
      expiresAt: z.iso.datetime().optional(),
      scopes: z.array(z.string().max(200)).max(20),
    })
    .strict();
  const oauthStart = z
    .object({
      state: z.string().min(1).max(512),
      authorizationUrl: z
        .string()
        .max(8192)
        .refine((value) => {
          try {
            const url = new URL(value);
            return (
              ['http:', 'https:'].includes(url.protocol) &&
              !url.username &&
              !url.password
            );
          } catch {
            return false;
          }
        }),
      expiresAt: z.iso.datetime(),
    })
    .strict();
  async function oauth<T>(
    id: string,
    suffix: string,
    init: RequestInit,
    signal: AbortSignal,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const response = await request(
      `/connections/${encodeURIComponent(id)}/oauth${suffix}`,
      init,
      signal,
      false,
      'mcp',
      25_000,
    );
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success)
      throw new ChatApiError(
        0,
        'Unexpected MCP authorization response. Reload authorization status before trying again.',
      );
    return parsed.data;
  }
  const modelTools = {
    async getModelToolCatalog(signal: AbortSignal, connectionId?: string) {
      const query = connectionId
        ? `?${new URLSearchParams({ connectionId: z.uuid().parse(connectionId) })}`
        : '';
      const response = await request(
        `/catalog${query}`,
        {},
        signal,
        false,
        'model-tools',
        30_000,
      );
      return z
        .object({ tools: z.array(modelToolDefinitionSchema) })
        .strict()
        .parse(await response.json());
    },
    setToolPolicy: (
      id: string,
      input: { revision: number; policy: ToolPolicy },
      signal: AbortSignal,
    ) =>
      json(
        `/${encodeURIComponent(id)}/tool-policy`,
        {
          method: 'PUT',
          body: JSON.stringify(toolPolicyUpdateSchema.parse(input)),
        },
        signal,
      ),
    approveToolCall: (
      id: string,
      input: { runId: string; callId: string; approved: boolean },
      signal: AbortSignal,
    ) =>
      json(
        `/${encodeURIComponent(id)}/tool-approvals`,
        {
          method: 'POST',
          body: JSON.stringify(toolApprovalSchema.parse(input)),
        },
        signal,
      ),
  };
  const client = {
    mcpOAuthStatus: (id: string, signal: AbortSignal) =>
      oauth(id, '/status', {}, signal, oauthStatus),
    startMcpOAuth: (id: string, redirectUri: string, signal: AbortSignal) =>
      oauth(
        id,
        '/start',
        { method: 'POST', body: JSON.stringify({ redirectUri }) },
        signal,
        oauthStart,
      ),
    completeMcpOAuth: (
      id: string,
      state: string,
      code: string,
      signal: AbortSignal,
    ) =>
      oauth(
        id,
        '/complete',
        { method: 'POST', body: JSON.stringify({ state, code }) },
        signal,
        oauthStatus,
      ),
    disconnectMcpOAuth: (id: string, signal: AbortSignal) =>
      oauth(id, '', { method: 'DELETE' }, signal, oauthStatus),
    setImages: (
      id: string,
      input: { revision: number; documentIds: string[]; consent: boolean },
      signal: AbortSignal,
    ) => {
      const validated = z
        .object({
          revision: z.number().int().nonnegative(),
          documentIds: z
            .array(z.uuid())
            .max(4)
            .refine(
              (ids) => new Set(ids).size === ids.length,
              'Image IDs must be unique',
            ),
          consent: z.boolean(),
        })
        .strict()
        .refine(
          (value) => !value.documentIds.length || value.consent,
          'Consent is required to send image pixels',
        )
        .parse(input);
      return json(
        `/${encodeURIComponent(id)}/images`,
        { method: 'POST', body: JSON.stringify(validated) },
        signal,
      );
    },
    async mcpConnections(signal: AbortSignal) {
      return mcpConnectionSchema
        .array()
        .parse(
          await (
            await request('/connections', {}, signal, false, 'mcp')
          ).json(),
        );
    },
    async saveMcp(
      input: McpConnectionInput,
      id: string | undefined,
      signal: AbortSignal,
    ) {
      return mcpConnectionSchema.parse(
        await (
          await request(
            `/connections${id ? '/' + encodeURIComponent(id) : ''}`,
            { method: 'POST', body: JSON.stringify(input) },
            signal,
            false,
            'mcp',
          )
        ).json(),
      );
    },
    async deleteMcp(id: string, signal: AbortSignal) {
      await request(
        `/connections/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
        signal,
        false,
        'mcp',
      );
    },
    async mcpCatalog(id: string, signal: AbortSignal) {
      return mcpCatalogSchema.parse(
        await (
          await request(
            `/connections/${encodeURIComponent(id)}/catalog`,
            { method: 'POST' },
            signal,
            false,
            'mcp',
            30_000,
          )
        ).json(),
      );
    },
    async mcpExecutions(signal: AbortSignal) {
      return mcpExecutionSchema
        .array()
        .parse(
          await (await request('/executions', {}, signal, false, 'mcp')).json(),
        );
    },
    async executeMcp(input: McpExecutionInput, signal: AbortSignal) {
      return mcpExecutionSchema.parse(
        await (
          await request(
            '/executions',
            { method: 'POST', body: JSON.stringify(input) },
            signal,
            false,
            'mcp',
            30_000,
          )
        ).json(),
      );
    },
    async archiveMcp(id: string, signal: AbortSignal) {
      return mcpExecutionSchema.parse(
        await (
          await request(
            `/executions/${encodeURIComponent(id)}`,
            { method: 'DELETE' },
            signal,
            false,
            'mcp',
          )
        ).json(),
      );
    },
    async cancelMcp(id: string, signal: AbortSignal) {
      return mcpExecutionSchema.parse(
        await (
          await request(
            `/executions/${encodeURIComponent(id)}/cancel`,
            { method: 'POST' },
            signal,
            false,
            'mcp',
          )
        ).json(),
      );
    },
    updateMcpContext: (
      id: string,
      revision: number,
      executionId: string | null,
      signal: AbortSignal,
    ) =>
      json(
        `/${encodeURIComponent(id)}/mcp-context`,
        { method: 'POST', body: JSON.stringify({ revision, executionId }) },
        signal,
      ),
    async documents(signal: AbortSignal) {
      return documentSchema
        .array()
        .parse(
          await (await request('', {}, signal, false, 'documents')).json(),
        );
    },
    async uploadDocument(
      file: File,
      projectId: string | null,
      signal: AbortSignal,
    ) {
      const body = new FormData();
      body.set('file', file);
      if (projectId) body.set('projectId', projectId);
      return documentSchema.parse(
        await (
          await request(
            '',
            { method: 'POST', body },
            signal,
            false,
            'documents',
          )
        ).json(),
      );
    },
    async downloadDocument(id: string, signal: AbortSignal) {
      return (
        await request(
          `/${encodeURIComponent(id)}/content`,
          {},
          signal,
          false,
          'documents',
        )
      ).blob();
    },
    async documentAction(
      id: string,
      action: 'retry' | 'cancel',
      signal: AbortSignal,
    ) {
      return documentSchema.parse(
        await (
          await request(
            `/${encodeURIComponent(id)}/${action}`,
            { method: 'POST' },
            signal,
            false,
            'documents',
          )
        ).json(),
      );
    },
    async deleteDocument(id: string, signal: AbortSignal) {
      await request(
        `/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
        signal,
        false,
        'documents',
      );
    },
    async retrieveDocuments(input: DocumentQuery, signal: AbortSignal) {
      return documentContextSchema.parse(
        await (
          await request(
            '/retrieve',
            { method: 'POST', body: JSON.stringify(input) },
            signal,
            false,
            'documents',
          )
        ).json(),
      );
    },
    updateDocuments: (
      id: string,
      revision: number,
      selection: DocumentQuery | null,
      signal: AbortSignal,
    ) =>
      json(
        `/${encodeURIComponent(id)}/documents`,
        { method: 'POST', body: JSON.stringify({ revision, selection }) },
        signal,
      ),
    async webCapabilities(signal: AbortSignal) {
      return webCapabilitiesSchema.parse(
        await (await request('', {}, signal, false, 'web-search')).json(),
      );
    },
    async webSearch(
      provider: SearchProvider,
      query: string,
      signal: AbortSignal,
    ) {
      const response = await request(
        '',
        { method: 'POST', body: JSON.stringify({ provider, query }) },
        signal,
        false,
        'web-search',
        25_000,
      );
      const result = webContextSchema.safeParse(await response.json());
      if (!result.success)
        throw new ChatApiError(
          0,
          'Unexpected search response. No sources were attached.',
        );
      return result.data;
    },
    async webExtract(url: string, signal: AbortSignal) {
      const input = webExtractInputSchema.safeParse({ url });
      if (!input.success)
        throw new ChatApiError(
          400,
          'Enter an absolute HTTP(S) URL without credentials (maximum 2,000 characters).',
        );
      const response = await request(
        '/extract',
        { method: 'POST', body: JSON.stringify(input.data) },
        signal,
        false,
        'web',
        45_000,
      );
      const result = webContextSchema.safeParse(
        await response.json().catch(() => undefined),
      );
      if (!result.success)
        throw new ChatApiError(
          0,
          'Unexpected URL reading response. No sources were attached.',
        );
      return result.data;
    },
    updateWebSources: (
      id: string,
      revision: number,
      selection: { searchId: string; sourceIds: string[] } | null,
      signal: AbortSignal,
    ) =>
      json(
        `/${encodeURIComponent(id)}/web-sources`,
        { method: 'POST', body: JSON.stringify({ revision, selection }) },
        signal,
      ),
    async preferences(signal: AbortSignal) {
      return preferencesSchema.parse(
        await (await request('', {}, signal, false, 'preferences')).json(),
      );
    },
    async savePreferences(input: Preferences, signal: AbortSignal) {
      return preferencesSchema.parse(
        await (
          await request(
            '',
            { method: 'POST', body: JSON.stringify(input) },
            signal,
            false,
            'preferences',
          )
        ).json(),
      );
    },
    async context(id: string, signal: AbortSignal) {
      return contextPreviewSchema.parse(
        await (
          await request(`/${encodeURIComponent(id)}/context`, {}, signal)
        ).json(),
      );
    },
    updateContext: (id: string, input: ContextUpdate, signal: AbortSignal) =>
      json(
        `/${encodeURIComponent(id)}/context`,
        { method: 'POST', body: JSON.stringify(input) },
        signal,
      ),
    async backup(signal: AbortSignal) {
      return (await request('', {}, signal, false, 'backup', 300_000)).blob();
    },
    async importBackup(input: ImportRequest, signal: AbortSignal) {
      const response = await request(
        '/import',
        { method: 'POST', body: JSON.stringify(input) },
        signal,
        false,
        'backup',
        300_000,
      );
      const result = importResultSchema.safeParse(await response.json());
      if (!result.success)
        throw new ChatApiError(
          0,
          'Unexpected import response. Retry without changing the selected file to safely recover the receipt.',
        );
      return result.data;
    },
    async projects(signal: AbortSignal) {
      return projectSchema
        .array()
        .max(20)
        .parse(await (await request('', {}, signal, false, 'projects')).json());
    },
    async saveProject(input: ProjectInput, signal: AbortSignal, id?: string) {
      const response = await request(
        id ? `/${encodeURIComponent(id)}` : '',
        { method: 'POST', body: JSON.stringify(input) },
        signal,
        false,
        'projects',
      );
      return projectSchema.parse(await response.json());
    },
    async deleteProject(id: string, signal: AbortSignal) {
      await request(
        `/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
        signal,
        false,
        'projects',
      );
    },
    async providers(signal: AbortSignal) {
      const response = await request('', {}, signal, false, 'providers');
      return providerSummarySchema
        .array()
        .max(1000)
        .parse(await response.json());
    },
    async saveProvider(input: ProviderInput, signal: AbortSignal, id?: string) {
      const response = await request(
        id ? `/${encodeURIComponent(id)}` : '',
        { method: 'POST', body: JSON.stringify(input) },
        signal,
        false,
        'providers',
      );
      return providerSummarySchema.parse(await response.json());
    },
    async deleteProvider(id: string, signal: AbortSignal) {
      await request(
        `/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
        signal,
        false,
        'providers',
      );
    },
    async models(signal: AbortSignal, providerId?: string) {
      const response = await request(
        providerId ? `?providerId=${encodeURIComponent(providerId)}` : '',
        {},
        signal,
        false,
        'models',
      );
      return modelCatalogSchema.parse(await response.json());
    },
    async search(query: string, signal: AbortSignal) {
      const response = await request(
        `?q=${encodeURIComponent(query)}`,
        {},
        signal,
        false,
        'search',
      );
      return historySearchResultSchema
        .array()
        .max(50)
        .parse(await response.json());
    },
    updateHistory: (id: string, input: HistoryUpdate, signal: AbortSignal) =>
      json(
        `/${encodeURIComponent(id)}/history`,
        { method: 'POST', body: JSON.stringify(input) },
        signal,
      ),
    async export(
      id: string,
      format: 'json' | 'markdown' | 'pdf',
      signal: AbortSignal,
    ) {
      return (
        await request(
          `/${encodeURIComponent(id)}/export?format=${format}`,
          {},
          signal,
          false,
          'conversations',
          format === 'pdf' ? 20_000 : 10_000,
        )
      ).blob();
    },
    async history(
      signal: AbortSignal,
      options: { archived?: boolean; projectId?: string; cursor?: string } = {},
    ) {
      const query = new URLSearchParams({
        archived: String(options.archived ?? false),
      });
      if (options.projectId !== undefined)
        query.set('projectId', options.projectId);
      if (options.cursor !== undefined) query.set('cursor', options.cursor);
      const response = await request(`?${query}`, {}, signal, false, 'history');
      return historyPageSchema.parse(await response.json());
    },
    async list(signal: AbortSignal) {
      const response = await request('', {}, signal);
      return conversationSchema.array().parse(await response.json());
    },
    create: (signal: AbortSignal, projectId?: string) =>
      json(
        '',
        {
          method: 'POST',
          ...(projectId ? { body: JSON.stringify({ projectId }) } : {}),
        },
        signal,
      ),
    get: (id: string, signal: AbortSignal) =>
      json(`/${encodeURIComponent(id)}`, {}, signal),
    command: (id: string, command: ChatCommand, signal: AbortSignal) =>
      json(
        `/${encodeURIComponent(id)}/commands`,
        { method: 'POST', body: JSON.stringify(command) },
        signal,
        // Allow bounded model discovery and image preparation to return their
        // actionable errors before the client deadline (caller abort still wins).
        30_000,
      ),
    stop: (id: string, runId: string, signal: AbortSignal) =>
      json(
        `/${encodeURIComponent(id)}/stop`,
        { method: 'POST', body: JSON.stringify({ runId }) },
        signal,
      ),
    async delete(id: string, signal: AbortSignal) {
      await request(`/${encodeURIComponent(id)}`, { method: 'DELETE' }, signal);
    },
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
  return { client, modelTools };
}

export function createChatClient(
  serverUrl: string,
  token: string,
  fetcher: typeof fetch = globalThis.fetch,
) {
  return createClient(
    serverUrl,
    'spike',
    `Bearer ${token}`,
    undefined,
    'omit',
    fetcher,
  ).client;
}

export function createAccountChatClient(
  serverUrl: string,
  auth: AccountChatAuth,
  fetcher: typeof fetch = globalThis.fetch,
) {
  const { client, modelTools } = createClient(
    serverUrl,
    'chat',
    auth.sessionToken ? `Bearer ${auth.sessionToken}` : '',
    auth.sessionToken ? undefined : auth.csrfToken,
    auth.sessionToken ? 'omit' : 'same-origin',
    fetcher,
  );
  return { ...client, ...modelTools };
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
