import { randomUUID } from 'node:crypto';
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  stepCountIs,
  streamText,
  toUIMessageStream,
  validateUIMessages,
  type ToolSet,
} from 'ai';
import type { z } from 'zod';
import type {
  ChatMessage,
  MessageMetadata,
  ModelCapabilities,
  sendMessageSchema,
  User,
} from '../../shared/api.js';
import type { FileService } from '../files/files.js';
import { HttpError } from '../http.js';
import type { ProjectService } from '../projects/projects.js';
import type { ModelCatalog } from '../providers/models.js';
import type { ProviderService } from '../providers/providers.js';
import type { SettingsService } from '../settings/settings.js';
import { errorMessage, type McpService } from '../tools/mcp.js';
import { createWebTools } from '../tools/web.js';
import type { ChatService } from './chats.js';
import { buildContext, estimateTokens } from './context.js';
import type { RunRegistry } from './runs.js';

type SendMessage = z.infer<typeof sendMessageSchema>;

const MAX_STEPS = 10;

export interface ReplyDependencies {
  chats: ChatService;
  runs: RunRegistry;
  files: FileService;
  projects: ProjectService;
  providers: ProviderService;
  catalog: ModelCatalog;
  settings: SettingsService;
  mcp: McpService;
  /** Injected in tests to reach a fake search provider. */
  fetcher?: typeof fetch;
}

/** Records an incoming message and streams the assistant's reply. */
export class ReplyService {
  constructor(private readonly deps: ReplyDependencies) {}

  async send(user: User, chatId: string, body: SendMessage): Promise<Response> {
    const { chats, runs, projects, providers } = this.deps;
    const [message] = await validateUIMessages<ChatMessage>({
      messages: [body.message],
    }).catch((error: unknown) => {
      throw new HttpError(400, `Invalid message: ${errorMessage(error)}`);
    });
    // A saved chat keeps its own project (it may have been moved); the
    // client's choice only applies to a chat being created.
    const saved = chats.find(user.id, chatId);
    const projectId = saved ? saved.projectId : body.projectId;
    const project = projectId ? projects.get(user.id, projectId) : null;
    providers.get(body.model.providerId);

    const controller = runs.start(chatId);
    let closeTools = async () => {};
    try {
      chats.ensure(user.id, chatId, {
        projectId: project?.id ?? null,
        providerId: body.model.providerId,
        modelId: body.model.modelId,
        webSearch: body.webSearch,
      });
      chats.receive(chatId, message!, body.parentId);
      const history = chats.messages(chatId);
      const capabilities = await this.deps.catalog.capabilities(
        body.model.providerId,
        body.model.modelId,
      );
      const toolset = capabilities.tools
        ? await this.tools(user, body.webSearch)
        : { tools: {}, close: async () => {} };
      closeTools = toolset.close;
      return await this.stream(user, chatId, body, {
        history,
        project,
        capabilities,
        tools: toolset.tools,
        signal: controller.signal,
        onEnd: () => void closeTools(),
      });
    } catch (error) {
      runs.finish(chatId);
      await closeTools();
      throw error;
    }
  }

  /** Web search (when enabled for the chat) plus the user's MCP tools. */
  private async tools(user: User, webSearch: boolean) {
    const { settings, mcp } = this.deps;
    const search = settings.webSearch();
    const web: ToolSet =
      webSearch && search.provider && search.apiKey
        ? createWebTools(search, this.deps.fetcher)
        : {};
    const remote = await mcp.toolsForChat(user.id);
    for (const warning of remote.warnings)
      console.warn(`MCP server unavailable for ${user.username}: ${warning}`);
    return { tools: { ...web, ...remote.tools }, close: remote.close };
  }

  private async stream(
    user: User,
    chatId: string,
    body: SendMessage,
    run: {
      history: ChatMessage[];
      project: ReturnType<ProjectService['get']> | null;
      capabilities: ModelCapabilities;
      tools: ToolSet;
      signal: AbortSignal;
      onEnd: () => void;
    },
  ) {
    const { chats, runs, providers, files } = this.deps;
    const { providerId, modelId } = body.model;
    const { capabilities } = run;
    const toolTokens = estimateTokens(
      JSON.stringify(
        Object.entries(run.tools).map(([name, tool]) => [
          name,
          tool.description,
        ]),
      ),
    );
    const context = await buildContext(run.history, {
      user,
      project: run.project,
      contextWindow: capabilities.contextWindow,
      vision: capabilities.vision,
      files,
      reservedTokens:
        Math.min(8192, Math.floor(capabilities.contextWindow / 4)) +
        toolTokens * 2,
    });
    const result = streamText({
      model: providers.languageModel(providerId, modelId),
      instructions: context.system,
      messages: await convertToModelMessages(context.messages, {
        tools: run.tools,
        ignoreIncompleteToolCalls: true,
      }),
      tools: run.tools,
      stopWhen: stepCountIs(MAX_STEPS),
      abortSignal: run.signal,
      // Failures are logged once, briefly, by the UI stream's onError below.
      onError: () => {},
    });

    let failure: string | undefined;
    const stream = toUIMessageStream<ToolSet, ChatMessage>({
      stream: result.stream,
      originalMessages: run.history,
      generateMessageId: randomUUID,
      messageMetadata: ({ part }): MessageMetadata | undefined => {
        if (part.type === 'start')
          return {
            createdAt: Date.now(),
            providerId,
            modelId,
            ...(context.omitted ? { omittedMessages: context.omitted } : {}),
          };
        if (part.type === 'finish')
          return {
            inputTokens: part.totalUsage.inputTokens,
            outputTokens: part.totalUsage.outputTokens,
          };
        return undefined;
      },
      // The AI SDK may report the same error more than once; log it once.
      onError: (error) => {
        const message = errorMessage(error);
        if (failure === undefined)
          console.error(`Generation failed in chat ${chatId}: ${message}`);
        failure = message;
        return message;
      },
      onEnd: ({ responseMessage }) => {
        run.onEnd();
        const settled = settleParts(responseMessage);
        const reply: ChatMessage = failure
          ? { ...settled, metadata: { ...settled.metadata, error: failure } }
          : settled;
        try {
          chats.saveReply(chatId, reply);
        } catch (error) {
          // The chat may have been deleted while the reply was streaming.
          console.warn(`Could not save reply in chat ${chatId}:`, error);
        }
      },
    });
    return createUIMessageStreamResponse({
      stream,
      consumeSseStream: ({ stream: copy }) => runs.record(chatId, copy),
    });
  }
}

/** Marks text left mid-stream by a stop or error as finished. */
function settleParts(message: ChatMessage): ChatMessage {
  return {
    ...message,
    parts: message.parts.map((part) =>
      (part.type === 'text' || part.type === 'reasoning') &&
      part.state === 'streaming'
        ? { ...part, state: 'done' }
        : part,
    ),
  };
}
