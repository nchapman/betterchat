import type { ImageSource } from '../../shared/images.js';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  jsonSchema,
  streamText,
  type Tool,
  type JSONSchema7,
  type ModelMessage,
} from 'ai';
import type { ChatMessage, Conversation } from '../../shared/chat.js';
import type { GenerationParameters } from '../../shared/context.js';
import {
  MAX_MODEL_TOOLS,
  modelToolDefinitionSchema,
  providerToolCallSchema,
  type ModelToolDefinition,
  type ModelToolRuntime,
  type ModelToolTurn,
  type ProviderToolCall,
} from '../../shared/model-tools.js';
type ProviderConfig = {
  baseURL: string;
  model: string;
  apiKey?: string | undefined;
  headers?: Record<string, string>;
};

export type ModelEvent =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool-call'; call: ProviderToolCall }
  | {
      type: 'finish';
      reason: string;
      usage?: NonNullable<Conversation['run']>['usage'];
    };
export type PreparedImage = {
  data: Uint8Array;
  mediaType: 'image/jpeg';
  source: ImageSource;
};
export type CommandResources = {
  images?: PreparedImage[];
  tools?: ModelToolRuntime;
};
export type Generate = (
  messages: ChatMessage[],
  signal: AbortSignal,
  model?: string,
  context?: {
    images?: PreparedImage[];
    ownerId?: string;
    providerId?: string;
    instructions?: string;
    parameters?: GenerationParameters;
    tools?: ModelToolDefinition[];
    toolTurns?: ModelToolTurn[];
  },
) => AsyncIterable<ModelEvent>;

export function createGenerator(config: ProviderConfig): Generate {
  const provider = createOpenAICompatible({
    name: 'betterchat-spike',
    baseURL: config.baseURL,
    ...(config.headers ? { headers: config.headers } : {}),
    ...(config.apiKey ? { apiKey: config.apiKey } : {}),
    // Do not forward credentials through redirects to an unexpected host.
    fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }),
  });
  return async function* generate(messages, signal, model, context) {
    const lastUser = messages.findLastIndex(
      (message) => message.role === 'user',
    );
    if (context?.images?.length && lastUser < 0)
      throw new Error('Images require a user message');
    const modelMessages: ModelMessage[] = messages.map(
      ({ role, text }, index) =>
        index === lastUser && context?.images?.length
          ? {
              role: 'user' as const,
              content: [
                { type: 'text' as const, text },
                ...context.images.map((image) => ({
                  type: 'file' as const,
                  mediaType: image.mediaType,
                  data: image.data,
                })),
              ],
            }
          : { role, content: text },
    );
    try {
      for (const turn of context?.toolTurns ?? []) {
        const call = providerToolCallSchema.parse(turn.call);
        modelMessages.push(
          {
            role: 'assistant',
            content: [
              ...(turn.text
                ? [{ type: 'text' as const, text: turn.text }]
                : []),
              {
                type: 'tool-call',
                toolCallId: call.id,
                toolName: call.name,
                input: call.arguments,
              },
            ],
          },
          {
            role: 'tool',
            content: [
              {
                type: 'tool-result',
                toolCallId: call.id,
                toolName: call.name,
                output: { type: 'text', value: turn.result },
              },
            ],
          },
        );
      }
      const definitions = modelToolDefinitionSchema
        .array()
        .max(MAX_MODEL_TOOLS)
        .parse(context?.tools ?? []);
      if (
        new Set(definitions.map(({ name }) => name)).size !== definitions.length
      )
        throw new Error('Duplicate tool names');
      const tools = Object.fromEntries(
        definitions.map((definition) => [
          definition.name,
          {
            description: definition.description,
            // The shared contract bounds the dynamic JSON schema. Argument/schema
            // validation and execution remain the conversation runtime's job.
            inputSchema: jsonSchema(definition.inputSchema as JSONSchema7),
            // Deliberately no execute: one request, then return calls to the domain.
          } satisfies Tool,
        ]),
      );
      const result = streamText({
        model: provider.chatModel(model ?? config.model),
        ...(context?.instructions ? { system: context.instructions } : {}),
        messages: modelMessages,
        ...(definitions.length
          ? { tools, toolChoice: 'auto' as const }
          : { toolChoice: 'none' as const }),
        abortSignal: signal,
        maxOutputTokens: context?.parameters?.maxOutputTokens ?? 2048,
        ...(context?.parameters?.temperature !== undefined
          ? { temperature: context.parameters.temperature }
          : {}),
        maxRetries: 0,
        // SDK defaults log raw provider errors. Surface a redacted error at our boundary.
        onError: () => {},
      });
      for await (const part of result.stream) {
        if (part.type === 'error')
          throw new Error('Provider generation failed');
        if (part.type === 'tool-call') {
          // The SDK surfaces malformed/unknown calls as dynamic, invalid parts,
          // not necessarily as stream errors. Never silently skip them.
          if (part.invalid) throw new Error('Invalid provider tool call');
          yield {
            type: 'tool-call',
            call: providerToolCallSchema.parse({
              id: part.toolCallId,
              name: part.toolName,
              arguments: part.input,
            }),
          };
        }
        if (part.type === 'reasoning-delta')
          yield { type: 'reasoning', text: part.text };
        if (part.type === 'text-delta') yield { type: 'text', text: part.text };
        if (part.type === 'finish') {
          const reported = part.totalUsage;
          const usage = Object.fromEntries(
            ['inputTokens', 'outputTokens', 'totalTokens'].flatMap((key) => {
              const value = reported[key as keyof typeof reported];
              return typeof value === 'number' &&
                Number.isSafeInteger(value) &&
                value >= 0
                ? [[key, value]]
                : [];
            }),
          );
          yield {
            type: 'finish',
            reason: part.finishReason,
            ...(Object.keys(usage).length ? { usage } : {}),
          };
        }
      }
    } catch {
      // Includes thrown SDK transport errors and invalid dynamic tool inputs.
      // Never expose provider bodies, credentials, arguments, or SDK causes.
      throw new Error('Provider generation failed');
    }
  };
}
