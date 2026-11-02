import { ModelToolGateway, ModelToolError } from '../services/model-tools.js';
import {
  toolApprovalSchema,
  toolPolicyUpdateSchema,
} from '../../shared/model-tools.js';
import {
  ResourceAdmissionError,
  visionAdmission,
} from '../services/resource-admission.js';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { imageSourceSchema, type ImageSource } from '../../shared/images.js';
import type { CommandResources } from '../spike/provider.js';
import {
  normalizeVisionImages,
  VisionNormalizationError,
} from '../services/vision-normalizer.js';
import { getCookie } from 'hono/cookie';
import { exportPdf, PdfExportError } from '../services/pdf-export.js';
import { bodyLimit } from 'hono/body-limit';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { chatCommandSchema, stopCommandSchema } from '../../shared/chat.js';
import { SESSION_COOKIE_NAME } from '../routes/auth.js';
import { AccountService } from '../services/accounts.js';
import { ChatError, type ConversationService } from '../spike/conversations.js';

import type { ModelCatalogService } from '../services/model-catalog.js';
import { ProviderError, type ProviderService } from '../services/providers.js';
import { providerInputSchema } from '../../shared/providers.js';
import {
  exportConversation,
  historyUpdateSchema,
  historyQuerySchema,
} from '../../shared/history.js';

import type { ProjectService } from '../services/projects.js';
import {
  projectInputSchema,
  createConversationSchema,
} from '../../shared/projects.js';

import {
  PortabilityError,
  type PortabilityService,
} from '../services/portability.js';
import { MAX_BACKUP_BYTES } from '../../shared/backup.js';
import { API_PATH } from '../../shared/api.js';

import type { PreferenceService } from '../services/preferences.js';
import {
  preferencesSchema,
  contextUpdateSchema,
  assembleContext,
  resolveDefaults,
} from '../../shared/context.js';
import type { Conversation } from '../../shared/chat.js';

import {
  WebSearchError,
  type WebSearchService,
} from '../services/web-search.js';
import {
  webSearchInputSchema,
  webExtractInputSchema,
  webSelectionSchema,
} from '../../shared/web-search.js';

import type { DocumentService } from '../services/documents.js';
import {
  documentQuerySchema,
  documentSelectionSchema,
  MAX_DOCUMENT_BYTES,
} from '../../shared/documents.js';

import { McpError, type McpService } from '../services/mcp.js';
import {
  mcpConnectionInputSchema,
  mcpExecutionInputSchema,
  mcpSelectionSchema,
} from '../../shared/mcp.js';

interface Variables {
  userId: string;
  sessionToken: string;
}

export function chatRoutes(
  service: ConversationService,
  accounts: AccountService,
  models?: ModelCatalogService,
  providers?: ProviderService,
  projects?: ProjectService,
  portability?: PortabilityService,
  preferences?: PreferenceService,
  webSearch?: WebSearchService,
  documents?: DocumentService,
  mcp?: McpService,
  allowedOrigins: string[] = [],
) {
  const app = new Hono<{ Variables: Variables }>();
  const modelTools = new ModelToolGateway(mcp, webSearch);
  function validateSession(token: string, ownerId: string) {
    const session = accounts.authenticate(token);
    if (
      !session ||
      session.user.id !== ownerId ||
      session.user.mustChangePassword
    )
      throw new ModelToolError(
        403,
        'The initiating session is no longer authorized.',
      );
  }
  app.use('*', async (context, next) => {
    const bearer = context.req
      .header('Authorization')
      ?.match(/^Bearer (.+)$/i)?.[1];
    const token = bearer ?? getCookie(context, SESSION_COOKIE_NAME);
    const session = accounts.authenticate(token);
    if (!session || !token) {
      return context.json(
        { error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } },
        401,
      );
    }
    if (
      context.req.method !== 'GET' &&
      !bearer &&
      !accounts.verifyCsrf(token, context.req.header('X-CSRF-Token'))
    ) {
      return context.json(
        {
          error: {
            code: 'CSRF_REJECTED',
            message: 'Session or CSRF token is invalid.',
          },
        },
        401,
      );
    }
    if (session.user.mustChangePassword)
      return context.json(
        {
          error: {
            code: 'PASSWORD_CHANGE_REQUIRED',
            message: 'Change your temporary password before using chat.',
          },
        },
        403,
      );
    context.set('sessionToken', token);
    context.set('userId', session.user.id);
    context.header('Cache-Control', 'no-store');
    await next();
  });
  app.use('*', (context, next) =>
    bodyLimit({
      maxSize:
        context.req.path === `${API_PATH}/chat/backup/import`
          ? MAX_BACKUP_BYTES + 1000
          : context.req.path === `${API_PATH}/chat/documents`
            ? MAX_DOCUMENT_BYTES + 6000
            : 40_000,
      onError: (context) =>
        context.json(
          {
            error: { code: 'TOO_LARGE', message: 'Request body is too large.' },
          },
          413,
        ),
    })(context, next),
  );
  app.onError((error, context) => {
    if (error instanceof ResourceAdmissionError)
      context.header('Retry-After', String(error.retryAfter));
    if (
      error instanceof ResourceAdmissionError ||
      error instanceof VisionNormalizationError ||
      error instanceof ChatError ||
      error instanceof ProviderError ||
      error instanceof PortabilityError ||
      error instanceof WebSearchError ||
      error instanceof McpError ||
      error instanceof ModelToolError
    )
      return context.json(
        { error: { code: 'CHAT_ERROR', message: error.message } },
        error.status,
      );
    return context.json(
      { error: { code: 'INTERNAL_ERROR', message: 'Unexpected chat error.' } },
      500,
    );
  });
  function defaultsFor(ownerId: string, conversation: Conversation) {
    return resolveDefaults(
      preferences?.get(ownerId) ?? { instructions: '', model: '' },
      conversation.projectId
        ? projects?.get(ownerId, conversation.projectId)
        : undefined,
      conversation.settings,
    );
  }
  if (preferences) {
    app.get('/preferences', (context) =>
      context.json(preferences.get(context.get('userId'))),
    );
    app.post('/preferences', async (context) => {
      const parsed = preferencesSchema.safeParse(
        await context.req.json().catch(() => null),
      );
      if (!parsed.success)
        return context.json(
          {
            error: {
              code: 'INVALID_PREFERENCES',
              message:
                'Provide bounded instructions, a model ID, generation settings, and current revision.',
            },
          },
          400,
        );
      return context.json(preferences.save(context.get('userId'), parsed.data));
    });
  }
  app.get('/conversations/:id/context', (context) => {
    const state = service.snapshot(
      context.req.param('id'),
      context.get('userId'),
    );
    const defaults = defaultsFor(context.get('userId'), state);
    return context.json({
      ...defaults,
      context: assembleContext(state, defaults).snapshot,
    });
  });
  app.post('/conversations/:id/context', async (context) => {
    const input = contextUpdateSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!input.success)
      return context.json(
        {
          error: {
            code: 'INVALID_CONTEXT',
            message:
              'Provide valid context settings or compaction and current revision.',
          },
        },
        400,
      );
    return context.json(
      service.updateContext(
        context.req.param('id'),
        context.get('userId'),
        input.data,
      ),
    );
  });
  app.get('/model-tools/catalog', async (context) => {
    const query = z
      .object({ connectionId: z.uuid().optional() })
      .strict()
      .safeParse(context.req.query());
    if (
      !query.success ||
      Object.values(context.req.queries()).some((values) => values.length !== 1)
    )
      throw new ChatError(400, 'Provide at most one MCP connection ID.');
    const signal = AbortSignal.any([
      context.req.raw.signal,
      AbortSignal.timeout(20_000),
    ]);
    const result = await modelTools.catalog(
      context.get('userId'),
      query.data.connectionId,
      signal,
    );
    validateSession(context.get('sessionToken'), context.get('userId'));
    signal.throwIfAborted();
    return context.json(result);
  });
  app.put('/conversations/:id/tool-policy', async (context) => {
    const input = toolPolicyUpdateSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!input.success)
      throw new ChatError(
        400,
        'Provide a valid tool policy and current revision.',
      );
    return context.json(
      service.setToolPolicy(
        context.req.param('id'),
        context.get('userId'),
        input.data.revision,
        input.data.policy,
      ),
    );
  });
  app.post('/conversations/:id/tool-approvals', async (context) => {
    const input = toolApprovalSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!input.success)
      throw new ChatError(
        400,
        'Provide a valid run, call, and approval decision.',
      );
    return context.json(
      service.approveTool(
        context.req.param('id'),
        context.get('userId'),
        input.data,
      ),
    );
  });
  app.get('/web-search', (context) =>
    context.json(
      webSearch?.capabilities() ?? {
        parallel: false,
        brave: false,
        retentionConfirmed: false,
        urlReading: false,
      },
    ),
  );
  app.post('/web-search', async (context) => {
    const input = webSearchInputSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!input.success)
      return context.json(
        {
          error: {
            code: 'INVALID_SEARCH',
            message:
              'Choose a provider and enter a query of at most 200 characters and 50 words.',
          },
        },
        400,
      );
    if (!webSearch)
      throw new WebSearchError(503, 'Web search is not configured.');
    const result = await webSearch.search(
      context.get('userId'),
      input.data.provider,
      input.data.query,
      context.req.raw.signal,
    );
    if (!accounts.authenticate(context.get('sessionToken')))
      return context.json(
        { error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } },
        401,
      );
    return context.json(result);
  });
  app.post('/web/extract', async (context) => {
    const input = webExtractInputSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!input.success)
      return context.json(
        {
          error: {
            code: 'INVALID_URL',
            message: 'Enter an absolute HTTP(S) URL without credentials.',
          },
        },
        400,
      );
    if (!webSearch)
      throw new WebSearchError(503, 'URL reading is not configured.');
    const result = await webSearch.extract(
      context.get('userId'),
      input.data.url,
      context.req.raw.signal,
    );
    if (!accounts.authenticate(context.get('sessionToken')))
      return context.json(
        { error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } },
        401,
      );
    return context.json(result);
  });
  app.post('/conversations/:id/web-sources', async (context) => {
    const input = webSelectionSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!input.success)
      return context.json(
        {
          error: {
            code: 'INVALID_SOURCES',
            message:
              'Provide the current revision and a valid source selection or null.',
          },
        },
        400,
      );
    service.snapshot(context.req.param('id'), context.get('userId'));
    if (input.data.selection && !webSearch)
      throw new WebSearchError(503, 'Web search is not configured.');
    const selection = input.data.selection;
    return context.json(
      service.updateWebSources(
        context.req.param('id'),
        context.get('userId'),
        input.data.revision,
        selection
          ? webSearch!.select(
              context.get('userId'),
              selection.searchId,
              selection.sourceIds,
            )
          : null,
      ),
    );
  });
  if (documents) {
    app.get('/documents', (c) => c.json(documents.list(c.get('userId'))));
    app.post('/documents', async (c) => {
      const form = await c.req.formData().catch(() => null),
        file = form?.get('file'),
        projectId = form?.get('projectId') ?? null;
      if (
        !(file instanceof File) ||
        form!.getAll('file').length !== 1 ||
        [...form!.keys()].some((key) => !['file', 'projectId'].includes(key)) ||
        (projectId !== null && typeof projectId !== 'string') ||
        projectId === ''
      )
        throw new ChatError(400, 'Upload one file and an optional project ID.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!accounts.authenticate(c.get('sessionToken')))
        return c.json(
          {
            error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' },
          },
          401,
        );
      return c.json(
        documents.upload(c.get('userId'), file.name, bytes, projectId),
        201,
      );
    });
    app.get('/documents/:id/content', (c) => {
      // Original downloads must remain usable even if derived text needs repair.
      const record = documents
        .list(c.get('userId'))
        .find((file) => file.id === c.req.param('id'));
      if (!record) throw new ChatError(404, 'Document not found.');
      c.header('Content-Type', 'application/octet-stream');
      c.header(
        'Content-Disposition',
        `attachment; filename="document"; filename*=UTF-8''${encodeURIComponent(record.name)}`,
      );
      c.header('X-Content-Type-Options', 'nosniff');
      return c.body(
        new Uint8Array(documents.original(c.get('userId'), record.id)),
      );
    });
    app.post('/documents/:id/retry', (c) =>
      c.json(documents.retry(c.get('userId'), c.req.param('id'))),
    );
    app.post('/documents/:id/cancel', (c) =>
      c.json(documents.cancel(c.get('userId'), c.req.param('id'))),
    );
    app.delete('/documents/:id', (c) => {
      documents.delete(c.get('userId'), c.req.param('id'));
      return c.body(null, 204);
    });
    app.post('/documents/retrieve', async (c) => {
      const input = documentQuerySchema.safeParse(
        await c.req.json().catch(() => null),
      );
      if (!input.success)
        throw new ChatError(
          400,
          'Choose one to five documents and a query of at most 200 characters.',
        );
      return c.json(documents.retrieve(c.get('userId'), input.data));
    });
    app.post('/conversations/:id/documents', async (c) => {
      const input = documentSelectionSchema.safeParse(
        await c.req.json().catch(() => null),
      );
      if (!input.success)
        throw new ChatError(
          400,
          'Provide a revision and valid document selection.',
        );
      service.snapshot(c.req.param('id'), c.get('userId'));
      const evidence = input.data.selection
        ? documents.retrieve(c.get('userId'), input.data.selection)
        : null;
      if (evidence && !evidence.sources.length)
        throw new ChatError(
          400,
          'No matching excerpts. Change the query or clear it to preview the beginning of the files.',
        );
      return c.json(
        service.updateDocumentSources(
          c.req.param('id'),
          c.get('userId'),
          input.data.revision,
          evidence,
        ),
      );
    });
  }
  if (mcp) {
    const base = '/mcp/connections/:id/oauth';
    app.get(`${base}/status`, (c) =>
      c.json(mcp.oauthStatus(c.get('userId'), c.req.param('id'))),
    );
    app.delete(base, async (c) =>
      c.json(
        await mcp.oauthDisconnect(
          c.get('userId'),
          c.req.param('id'),
          c.req.raw.signal,
        ),
      ),
    );
    for (const action of ['start', 'complete'] as const)
      app.post(`${base}/${action}`, async (c) => {
        const body = (await c.req.json().catch(() => null)) as Record<
          string,
          unknown
        > | null;
        const owner = c.get('userId');
        const token = c.get('sessionToken');
        const id = c.req.param('id');
        const validate = () => {
          const session = accounts.authenticate(token);
          if (
            !session ||
            session.user.id !== owner ||
            session.user.mustChangePassword
          )
            throw new McpError(403, 'Session unavailable.');
        };
        if (action === 'start') {
          if (
            typeof body?.redirectUri !== 'string' ||
            body.redirectUri.length > 2048
          )
            throw new McpError(400, 'Invalid OAuth redirect URI.');
          let uri: URL;
          try {
            uri = new URL(body.redirectUri);
          } catch {
            throw new McpError(400, 'Invalid OAuth redirect URI.');
          }
          if (
            !['http:', 'https:'].includes(uri.protocol) ||
            uri.username ||
            uri.password ||
            uri.hash ||
            uri.search !== '?mcp_oauth_callback=1' ||
            !(
              uri.origin === new URL(c.req.url).origin ||
              allowedOrigins.includes(uri.origin)
            )
          )
            throw new McpError(400, 'Untrusted OAuth redirect URI.');
          return c.json(
            await mcp.oauthStart(
              owner,
              token,
              id,
              body.redirectUri,
              c.req.raw.signal,
              validate,
            ),
          );
        }
        if (
          typeof body?.state !== 'string' ||
          !/^[a-f0-9]{64}$/.test(body.state) ||
          typeof body.code !== 'string' ||
          !body.code ||
          body.code.length > 4096
        )
          throw new McpError(400, 'Invalid OAuth completion.');
        return c.json(
          await mcp.oauthComplete(
            owner,
            token,
            id,
            body.state,
            body.code,
            c.req.raw.signal,
            validate,
          ),
        );
      });
    app.get('/mcp/connections', (c) => c.json(mcp.list(c.get('userId'))));
    for (const path of ['/mcp/connections', '/mcp/connections/:id'])
      app.post(path, async (c) => {
        const input = mcpConnectionInputSchema.safeParse(
          await c.req.json().catch(() => null),
        );
        if (!input.success)
          throw new ChatError(
            400,
            'Provide a trusted HTTP endpoint, bounded fields, and explicit enabled tool names.',
          );
        return c.json(mcp.save(c.get('userId'), input.data, c.req.param('id')));
      });
    app.delete('/mcp/connections/:id', (c) => {
      mcp.delete(c.get('userId'), c.req.param('id'));
      return c.body(null, 204);
    });
    app.post('/mcp/connections/:id/catalog', async (c) => {
      const catalog = await mcp.catalog(
        c.get('userId'),
        c.req.param('id'),
        c.req.raw.signal,
      );
      if (!accounts.authenticate(c.get('sessionToken')))
        return c.json(
          {
            error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' },
          },
          401,
        );
      return c.json(catalog);
    });
    app.get('/mcp/executions', (c) => c.json(mcp.executions(c.get('userId'))));
    app.post('/mcp/executions', async (c) => {
      const input = mcpExecutionInputSchema.safeParse(
        await c.req.json().catch(() => null),
      );
      if (!input.success)
        throw new ChatError(
          400,
          'Approve one bounded MCP operation with a fresh request ID.',
        );
      if (!accounts.authenticate(c.get('sessionToken')))
        return c.json(
          {
            error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' },
          },
          401,
        );
      const execution = await mcp.execute(c.get('userId'), input.data);
      if (!accounts.authenticate(c.get('sessionToken')))
        return c.json(
          {
            error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' },
          },
          401,
        );
      return c.json(execution);
    });
    app.delete('/mcp/executions/:id', (c) =>
      c.json(mcp.archive(c.get('userId'), c.req.param('id'))),
    );
    app.post('/mcp/executions/:id/cancel', (c) =>
      c.json(mcp.cancel(c.get('userId'), c.req.param('id'))),
    );
    app.post('/conversations/:id/mcp-context', async (c) => {
      const input = mcpSelectionSchema.safeParse(
        await c.req.json().catch(() => null),
      );
      if (!input.success)
        throw new ChatError(
          400,
          'Provide a revision and an execution ID or null.',
        );
      service.snapshot(c.req.param('id'), c.get('userId'));
      return c.json(
        service.updateMcpContext(
          c.req.param('id'),
          c.get('userId'),
          input.data.revision,
          input.data.executionId
            ? mcp.context(c.get('userId'), input.data.executionId)
            : null,
        ),
      );
    });
  }
  if (portability) {
    app.get('/backup', (context) => {
      const backup = portability.export(context.get('userId'));
      context.header('Content-Type', 'application/json; charset=utf-8');
      context.header(
        'Content-Disposition',
        'attachment; filename="betterchat-backup-v2.json"',
      );
      return context.body(JSON.stringify(backup));
    });
    app.post('/backup/import', async (context) => {
      const input: unknown = await context.req.json().catch(() => null);
      const result = portability.import(context.get('userId'), input);
      documents?.wake();
      return context.json(result);
    });
  }
  app.get('/providers', (context) =>
    context.json(providers?.list(context.get('userId')) ?? []),
  );
  for (const path of ['/providers', '/providers/:id']) {
    app.post(path, async (context) => {
      if (!providers)
        return context.json(
          {
            error: {
              code: 'UNAVAILABLE',
              message: 'Connections are unavailable.',
            },
          },
          503,
        );
      const parsed = providerInputSchema.safeParse(
        await context.req.json().catch(() => null),
      );
      if (!parsed.success)
        return context.json(
          {
            error: {
              code: 'INVALID_PROVIDER',
              message: 'Invalid connection fields or headers.',
            },
          },
          400,
        );
      return context.json(
        providers.save(
          context.get('userId'),
          parsed.data,
          context.req.param('id'),
        ),
        path.endsWith(':id') ? 200 : 201,
      );
    });
  }
  app.delete('/providers/:id', (context) => {
    if (!providers)
      return context.json(
        {
          error: {
            code: 'UNAVAILABLE',
            message: 'Connections are unavailable.',
          },
        },
        503,
      );
    providers.delete(context.get('userId'), context.req.param('id'));
    return context.json({ deleted: true });
  });
  app.get('/models', async (context) => {
    const providerId = context.req.query('providerId');
    if (providerId) {
      if (!providers)
        throw new ProviderError(404, 'Provider connection not found.');
      return context.json(
        await providers.models(context.get('userId'), providerId),
      );
    }
    if (!models)
      return context.json(
        {
          error: {
            code: 'UNAVAILABLE',
            message: 'Model discovery is not configured.',
          },
        },
        503,
      );
    return context.json(await models.list());
  });
  if (projects) {
    app.get('/projects', (context) =>
      context.json(projects.list(context.get('userId'))),
    );
    app.post('/projects/:id?', async (context) => {
      const input = projectInputSchema.safeParse(
        await context.req.json().catch(() => null),
      );
      if (!input.success)
        return context.json(
          {
            error: {
              code: 'INVALID_PROJECT',
              message:
                'Provide a project name (1–80 characters), instructions (up to 8000 characters), and a valid model ID.',
            },
          },
          400,
        );
      return context.json(
        projects.save(
          context.get('userId'),
          input.data,
          context.req.param('id'),
        ),
      );
    });
    app.delete('/projects/:id', (context) => {
      projects.delete(context.get('userId'), context.req.param('id'));
      return context.json({ deleted: true });
    });
  }
  app.get('/history', (context) => {
    const queries = context.req.queries();
    if (Object.values(queries).some((values) => values.length !== 1))
      throw new ChatError(400, 'Invalid history filters.');
    const input = historyQuerySchema.safeParse(context.req.query());
    if (!input.success) throw new ChatError(400, 'Invalid history filters.');
    return context.json(service.historyPage(context.get('userId'), input.data));
  });
  app.get('/search', (context) => {
    const query = context.req.query('q')?.trim() ?? '';
    if (!query || query.length > 200)
      return context.json(
        {
          error: {
            code: 'INVALID_QUERY',
            message: 'Search requires 1–200 characters.',
          },
        },
        400,
      );
    return context.json(service.search(context.get('userId'), query));
  });
  app.post('/conversations/:id/history', async (context) => {
    const input = historyUpdateSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!input.success)
      return context.json(
        {
          error: {
            code: 'INVALID_HISTORY',
            message:
              'Provide a title of 1–120 characters or pin/archive change and current revision.',
          },
        },
        400,
      );
    if (input.data.projectId) {
      if (!projects) throw new ChatError(404, 'Project not found.');
      projects.get(context.get('userId'), input.data.projectId);
    }
    return context.json(
      service.updateHistory(
        context.req.param('id'),
        context.get('userId'),
        input.data,
      ),
    );
  });
  app.get('/conversations/:id/export', async (context) => {
    const format = context.req.query('format') ?? 'json';
    if (format !== 'json' && format !== 'markdown' && format !== 'pdf')
      return context.json(
        {
          error: {
            code: 'INVALID_FORMAT',
            message: 'Choose JSON, Markdown, or PDF.',
          },
        },
        400,
      );
    const conversation = service.snapshot(
      context.req.param('id'),
      context.get('userId'),
    );
    if (format === 'pdf') {
      try {
        const bytes = await exportPdf(
          exportConversation(conversation, 'text'),
          context.req.raw.signal,
          context.get('userId'),
        );
        context.header('Content-Type', 'application/pdf');
        context.header(
          'Content-Disposition',
          `attachment; filename="conversation-${conversation.id}.pdf"`,
        );
        return context.body(new Uint8Array(bytes));
      } catch (error) {
        if (
          !(error instanceof PdfExportError) &&
          !(error instanceof ResourceAdmissionError)
        )
          throw error;
        if (error.status === 429)
          context.header(
            'Retry-After',
            error instanceof ResourceAdmissionError
              ? String(error.retryAfter)
              : '2',
          );
        return context.json(
          { error: { code: 'PDF_EXPORT_FAILED', message: error.message } },
          error.status,
        );
      }
    }
    context.header(
      'Content-Type',
      format === 'json'
        ? 'application/json; charset=utf-8'
        : 'text/markdown; charset=utf-8',
    );
    context.header(
      'Content-Disposition',
      `attachment; filename="conversation-${conversation.id}.${format === 'json' ? 'json' : 'md'}"`,
    );
    return context.body(exportConversation(conversation, format));
  });
  app.get('/conversations', (context) =>
    context.json(service.list(context.get('userId'))),
  );
  app.post('/conversations', async (context) => {
    const text = await context.req.text();
    const input = createConversationSchema.safeParse(
      text
        ? (() => {
            try {
              return JSON.parse(text) as unknown;
            } catch {
              return null;
            }
          })()
        : {},
    );
    if (!input.success)
      return context.json(
        {
          error: {
            code: 'INVALID_PROJECT',
            message: 'Provide a valid project ID or omit it.',
          },
        },
        400,
      );
    if (input.data.projectId) {
      if (!projects) throw new ChatError(404, 'Project not found.');
      projects.get(context.get('userId'), input.data.projectId);
    }
    return context.json(
      service.create(context.get('userId'), input.data.projectId),
      201,
    );
  });
  app.delete('/conversations/:id', (context) => {
    service.delete(context.req.param('id'), context.get('userId'));
    return context.json({ deleted: true });
  });
  app.get('/conversations/:id', (context) =>
    context.json(
      service.snapshot(context.req.param('id'), context.get('userId')),
    ),
  );
  function originalImage(ownerId: string, documentId: string) {
    const metadata = documents
      ?.list(ownerId)
      .find((item) => item.id === documentId);
    if (!metadata || !documents)
      throw new ChatError(409, 'Selected image is unavailable.');
    const format = metadata.name.split('.').at(-1)?.toLowerCase();
    if (format !== 'png' && format !== 'jpg' && format !== 'jpeg')
      throw new ChatError(400, 'Only PNG and JPEG images are supported.');
    let bytes: Uint8Array;
    try {
      bytes = documents.original(ownerId, documentId);
    } catch {
      throw new ChatError(409, 'Selected image original is unavailable.');
    }
    const signature =
      format === 'png'
        ? Buffer.from(bytes.subarray(0, 8)).equals(
            Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
          )
        : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    if (
      !signature ||
      bytes.byteLength !== metadata.bytes ||
      createHash('sha256').update(bytes).digest('hex') !== metadata.sha256
    )
      throw new ChatError(
        409,
        'Selected image original does not match its metadata.',
      );
    const source: ImageSource = imageSourceSchema.parse({
      documentId,
      name: metadata.name,
      sha256: metadata.sha256,
      bytes: metadata.bytes,
      mediaType: format === 'png' ? 'image/png' : 'image/jpeg',
    });
    return { source, bytes, format: format as 'png' | 'jpg' | 'jpeg' };
  }
  app.post('/conversations/:id/images', async (context) => {
    const parsed = z
      .object({
        revision: z.number().int().nonnegative(),
        documentIds: z
          .array(z.uuid())
          .max(4)
          .refine((ids) => new Set(ids).size === ids.length),
        consent: z.boolean().optional(),
      })
      .strict()
      .safeParse(await context.req.json().catch(() => null));
    if (
      !parsed.success ||
      (parsed.data.documentIds.length && parsed.data.consent !== true)
    )
      throw new ChatError(
        400,
        'Select at most four unique images and explicitly consent to sending them.',
      );
    service.snapshot(context.req.param('id'), context.get('userId'));
    const sources = parsed.data.documentIds.map(
      (id) => originalImage(context.get('userId'), id).source,
    );
    return context.json(
      service.updateImageSources(
        context.req.param('id'),
        context.get('userId'),
        parsed.data.revision,
        sources,
      ),
    );
  });
  app.post('/conversations/:id/commands', async (context) => {
    const command = chatCommandSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!command.success)
      return context.json(
        {
          error: { code: 'INVALID_COMMAND', message: 'Invalid chat command.' },
        },
        400,
      );
    const replay = service.commandResult(
      context.req.param('id'),
      command.data,
      context.get('userId'),
    );
    if (replay) return context.json(replay, 202);
    service.commandReadiness(
      context.req.param('id'),
      command.data,
      context.get('userId'),
    );
    if (command.data.providerId) {
      if (!providers)
        throw new ProviderError(404, 'Provider connection not found.');
      providers.resolve(context.get('userId'), command.data.providerId);
    }
    const conversation = service.snapshot(
      context.req.param('id'),
      context.get('userId'),
    );
    const defaults = defaultsFor(context.get('userId'), conversation);
    defaults.model ||= command.data.providerId
      ? providers!.resolve(context.get('userId'), command.data.providerId).model
      : (models?.defaultModel ?? '');
    const resources: CommandResources = {};
    let validateToolPreparation: (() => void) | undefined;
    if (conversation.toolPolicy?.enabled) {
      if (!command.data.providerId || !providers)
        throw new ChatError(
          409,
          'Tools require an explicit saved provider connection.',
        );
      const ownerId = context.get('userId');
      const token = context.get('sessionToken');
      const providerId = command.data.providerId;
      const policy = JSON.stringify(conversation.toolPolicy);
      const providerFingerprint = () =>
        createHash('sha256')
          .update(JSON.stringify(providers.resolve(ownerId, providerId)))
          .digest('hex');
      const preparedProvider = providerFingerprint();
      const validate = () => {
        validateSession(token, ownerId);
        const current = service.snapshot(conversation.id, ownerId);
        if (
          JSON.stringify(current.toolPolicy) !== policy ||
          providerFingerprint() !== preparedProvider
        )
          throw new ChatError(
            409,
            'Tool policy or provider configuration changed. Review it and retry.',
          );
      };
      validateToolPreparation = () => {
        validate();
        const current = service.snapshot(conversation.id, ownerId);
        if (current.revision !== conversation.revision)
          throw new ChatError(
            409,
            'Conversation changed during tool preparation. Retry with the current revision.',
          );
      };
      validateToolPreparation();
      const catalog = await providers.models(ownerId, providerId);
      validateToolPreparation();
      context.req.raw.signal.throwIfAborted();
      const model = catalog.models.find(
        (item) => item.id === (command.data.model ?? defaults.model),
      );
      if (model?.capabilities?.toolCalling !== true)
        throw new ChatError(
          409,
          'The selected model does not explicitly support tool calling.',
        );
      const contextWindow =
        defaults.parameters?.contextWindow ?? model.contextWindow;
      if (
        !Number.isSafeInteger(contextWindow) ||
        !contextWindow ||
        contextWindow <= 0
      )
        throw new ChatError(
          409,
          'Tools require a known positive model context window.',
        );
      defaults.parameters = { ...defaults.parameters, contextWindow };
      resources.tools = await modelTools.prepare(
        ownerId,
        conversation.toolPolicy,
        AbortSignal.any([context.req.raw.signal, AbortSignal.timeout(20_000)]),
        validate,
      );
      validateToolPreparation();
    }
    if (conversation.imageSources?.length) {
      if (!command.data.providerId || !providers)
        throw new ChatError(
          409,
          'Images require an explicit saved provider connection.',
        );
      // Discovery and sanitization yield to other requests. Consent must not
      // cross a connection/credential/capability change during that interval.
      const connectionFingerprint = () =>
        createHash('sha256')
          .update(
            JSON.stringify(
              providers.resolve(
                context.get('userId'),
                command.data.providerId!,
              ),
            ),
          )
          .digest('hex');
      if (context.req.raw.signal.aborted)
        throw new ChatError(400, 'Request cancelled before acceptance.');
      const lease = visionAdmission.acquire(context.get('userId'));
      try {
        const preparedForConnection = connectionFingerprint();
        const catalog = await providers.models(
          context.get('userId'),
          command.data.providerId,
        );
        const model = command.data.model ?? defaults.model;
        if (
          catalog.models.find((item) => item.id === model)?.capabilities
            ?.imageInput !== true
        )
          throw new ChatError(
            409,
            'The selected model does not explicitly support image input.',
          );
        const originals = conversation.imageSources.map((source) => {
          const original = originalImage(
            context.get('userId'),
            source.documentId,
          );
          if (
            (
              ['documentId', 'name', 'sha256', 'bytes', 'mediaType'] as const
            ).some((key) => source[key] !== original.source[key])
          )
            throw new ChatError(409, 'Selected image metadata has changed.');
          return original;
        });
        const normalized = await normalizeVisionImages(
          originals,
          context.req.raw.signal,
          lease,
        );
        for (const original of originals) {
          const current = originalImage(
            context.get('userId'),
            original.source.documentId,
          );
          if (
            JSON.stringify(current.source) !== JSON.stringify(original.source)
          )
            throw new ChatError(
              409,
              'Selected image changed during preparation.',
            );
        }
        if (connectionFingerprint() !== preparedForConnection)
          throw new ChatError(
            409,
            'The selected connection changed during image preparation. Review it and retry.',
          );
        resources.images = normalized.map((image, index) => ({
          data: image.data,
          mediaType: 'image/jpeg',
          source: imageSourceSchema.parse({
            ...originals[index]!.source,
            normalized: {
              sha256: createHash('sha256').update(image.data).digest('hex'),
              bytes: image.data.byteLength,
              width: image.width,
              height: image.height,
            },
          }),
        }));
      } finally {
        lease.release();
      }
    }
    if (context.req.raw.signal.aborted)
      throw new ChatError(400, 'Request cancelled before acceptance.');
    validateToolPreparation?.();
    resources.tools?.validate();
    return context.json(
      service.command(
        context.req.param('id'),
        command.data,
        context.get('userId'),
        defaults,
        resources,
      ),
      202,
    );
  });
  app.post('/conversations/:id/stop', async (context) => {
    const command = stopCommandSchema.safeParse(
      await context.req.json().catch(() => null),
    );
    if (!command.success)
      return context.json(
        {
          error: { code: 'INVALID_COMMAND', message: 'Invalid stop command.' },
        },
        400,
      );
    return context.json(
      service.stop(
        context.req.param('id'),
        command.data.runId,
        context.get('userId'),
      ),
    );
  });
  app.get('/conversations/:id/events', (context) => {
    const id = context.req.param('id');
    const ownerId = context.get('userId');
    let wake: (() => void) | undefined;
    const unsubscribe = service.subscribe(id, () => wake?.(), ownerId);
    context.header('X-Accel-Buffering', 'no');
    return streamSSE(
      context,
      async (stream) => {
        stream.onAbort(() => wake?.());
        let revision = -1;
        try {
          while (!stream.aborted) {
            const session = accounts.authenticate(context.get('sessionToken'));
            if (!session || session.user.mustChangePassword) break;
            const snapshot = service.snapshot(id, ownerId);
            if (snapshot.revision !== revision) {
              await stream.writeSSE({
                event: 'snapshot',
                id: String(snapshot.revision),
                data: JSON.stringify(snapshot),
              });
              revision = snapshot.revision;
            }
            if (snapshot.run?.status !== 'running') break;
            await new Promise<void>((resolve) => {
              const heartbeat = setTimeout(done, 15_000);
              function done() {
                clearTimeout(heartbeat);
                wake = undefined;
                resolve();
              }
              wake = done;
              if (
                stream.aborted ||
                service.snapshot(id, ownerId).revision !== revision
              )
                done();
            });
            if (!stream.aborted) await stream.write(': keepalive\n\n');
          }
        } finally {
          unsubscribe();
        }
      },
      async () => unsubscribe(),
    );
  });
  return app;
}
