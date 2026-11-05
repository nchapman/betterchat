import { randomUUID } from 'node:crypto';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  extractReasoningMiddleware,
  wrapLanguageModel,
  type LanguageModel,
} from 'ai';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { Provider, providerSchema } from '../../shared/api.js';
import type { Db } from '../db/index.js';
import { providers, type ProviderRow } from '../db/schema.js';
import { notFound } from '../http.js';

type ProviderInput = z.infer<typeof providerSchema>;

export class ProviderService {
  constructor(
    private readonly db: Db,
    /** Injected in tests to reach a fake provider. */
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  list(): ProviderRow[] {
    return this.db.select().from(providers).orderBy(providers.createdAt).all();
  }

  get(id: string): ProviderRow {
    const row = this.db
      .select()
      .from(providers)
      .where(eq(providers.id, id))
      .get();
    if (!row) throw notFound('Model connection not found.');
    return row;
  }

  create(input: ProviderInput) {
    return this.db
      .insert(providers)
      .values({
        id: randomUUID(),
        name: input.name,
        baseUrl: input.baseUrl,
        apiKey: input.apiKey ?? '',
      })
      .returning()
      .get();
  }

  update(id: string, input: ProviderInput) {
    this.get(id);
    return this.db
      .update(providers)
      .set({
        name: input.name,
        baseUrl: input.baseUrl,
        ...(input.apiKey !== undefined ? { apiKey: input.apiKey } : {}),
      })
      .where(eq(providers.id, id))
      .returning()
      .get();
  }

  delete(id: string) {
    this.db.delete(providers).where(eq(providers.id, id)).run();
  }

  /** Returns an AI SDK language model for one of the provider's models. */
  languageModel(providerId: string, modelId: string): LanguageModel {
    const row = this.get(providerId);
    const provider = createOpenAICompatible({
      name: 'provider',
      baseURL: row.baseUrl,
      ...(row.apiKey ? { apiKey: row.apiKey } : {}),
      includeUsage: true,
      fetch: this.fetcher,
    });
    // Many open models stream their reasoning inside <think> tags.
    return wrapLanguageModel({
      model: provider.chatModel(modelId),
      middleware: extractReasoningMiddleware({ tagName: 'think' }),
    });
  }

  /** Lists model ids reported by the provider's `/models` endpoint. */
  async discoverModels(providerId: string): Promise<string[]> {
    const row = this.get(providerId);
    const response = await this.fetcher(`${row.baseUrl}/models`, {
      headers: row.apiKey ? { Authorization: `Bearer ${row.apiKey}` } : {},
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok)
      throw new Error(`The server answered ${response.status}.`);
    const body = (await response.json()) as { data?: { id?: unknown }[] };
    return (body.data ?? [])
      .map((model) => model.id)
      .filter((id): id is string => typeof id === 'string');
  }
}

export function toProvider(row: ProviderRow, isOwner: boolean): Provider {
  return isOwner
    ? {
        id: row.id,
        name: row.name,
        baseUrl: row.baseUrl,
        hasApiKey: Boolean(row.apiKey),
      }
    : { id: row.id, name: row.name };
}
