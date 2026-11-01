import type { ImageSource } from '../../shared/images.js';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { streamText } from 'ai';
import type { ChatMessage, Conversation } from '../../shared/chat.js';
import type { GenerationParameters } from '../../shared/context.js';
type ProviderConfig = {
  baseURL: string;
  model: string;
  apiKey?: string | undefined;
  headers?: Record<string, string>;
};

export type ModelEvent =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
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
export type CommandResources = { images?: PreparedImage[] };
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
    const result = streamText({
      model: provider.chatModel(model ?? config.model),
      ...(context?.instructions ? { system: context.instructions } : {}),
      messages: messages.map(({ role, text }, index) =>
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
      ),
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
      if (part.type === 'error') throw new Error('Provider generation failed');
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
  };
}
