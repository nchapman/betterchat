import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { streamText } from 'ai';
import type { ChatMessage } from '../../shared/chat.js';
type ProviderConfig = {
  baseURL: string;
  model: string;
  apiKey?: string | undefined;
  headers?: Record<string, string>;
};

export type ModelEvent =
  { type: 'text'; text: string } | { type: 'finish'; reason: string };
export type Generate = (
  messages: ChatMessage[],
  signal: AbortSignal,
  model?: string,
  context?: { ownerId?: string; providerId?: string; instructions?: string },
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
    const result = streamText({
      model: provider.chatModel(model ?? config.model),
      ...(context?.instructions ? { system: context.instructions } : {}),
      messages: messages.map(({ role, text }) => ({ role, content: text })),
      abortSignal: signal,
      maxOutputTokens: 2_048,
      maxRetries: 0,
      // SDK defaults log raw provider errors. Surface a redacted error at our boundary.
      onError: () => {},
    });
    for await (const part of result.stream) {
      if (part.type === 'error') throw new Error('Provider generation failed');
      if (part.type === 'text-delta') yield { type: 'text', text: part.text };
      if (part.type === 'finish')
        yield { type: 'finish', reason: part.finishReason };
    }
  };
}
