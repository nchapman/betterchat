import { and, eq } from 'drizzle-orm';
import type { Model, ModelCapabilities, ModelList } from '../../shared/api.js';
import type { Db } from '../db/index.js';
import { modelSettings } from '../db/schema.js';
import type { ProviderService } from './providers.js';

const DEFAULT_CONTEXT_WINDOW = 32_768;
const DISCOVERY_TTL_MS = 60_000;
const METADATA_TTL_MS = 24 * 60 * 60 * 1000;

interface KnownModel {
  name?: string;
  vision?: boolean;
  tools?: boolean;
  contextWindow?: number;
}

/**
 * Lists models across providers and resolves their capabilities from, in
 * order: owner overrides, models.dev metadata, and conservative defaults.
 */
export class ModelCatalog {
  private discovery = new Map<
    string,
    { expires: number; ids: Promise<string[]> }
  >();
  private metadata:
    { expires: number; models: Promise<Map<string, KnownModel>> } | undefined;

  constructor(
    private readonly db: Db,
    private readonly providers: ProviderService,
    private readonly options: {
      modelsDevEnabled: boolean;
      fetcher?: typeof fetch;
    },
  ) {}

  async list(): Promise<Omit<ModelList, 'defaultModel'>> {
    const providers = this.providers.list();
    if (providers.length === 0) return { models: [], errors: [] };
    // Discovery is network-bound: start all connections alongside metadata,
    // while retaining provider order and reporting failures independently.
    const [known, discoveries] = await Promise.all([
      this.knownModels(),
      Promise.allSettled(
        providers.map((provider) => this.discover(provider.id)),
      ),
    ]);
    const overrides = new Map(
      this.db
        .select()
        .from(modelSettings)
        .all()
        .map((row) => [`${row.providerId}/${row.modelId}`, row]),
    );
    const result: Omit<ModelList, 'defaultModel'> = { models: [], errors: [] };
    for (const [index, provider] of providers.entries()) {
      const discovery = discoveries[index]!;
      if (discovery.status === 'fulfilled') {
        for (const id of discovery.value)
          result.models.push(
            this.describe(
              provider.id,
              provider.name,
              id,
              known,
              overrides.get(`${provider.id}/${id}`),
            ),
          );
      } else {
        const error: unknown = discovery.reason;
        result.errors.push({
          providerId: provider.id,
          providerName: provider.name,
          message: error instanceof Error ? error.message : 'Unavailable',
        });
      }
    }
    return result;
  }

  async capabilities(
    providerId: string,
    modelId: string,
  ): Promise<ModelCapabilities> {
    const provider = this.providers.get(providerId);
    const { vision, tools, contextWindow } = this.describe(
      provider.id,
      provider.name,
      modelId,
      await this.knownModels(),
      this.db
        .select()
        .from(modelSettings)
        .where(
          and(
            eq(modelSettings.providerId, providerId),
            eq(modelSettings.modelId, modelId),
          ),
        )
        .get(),
    );
    return { vision, tools, contextWindow };
  }

  setOverrides(
    providerId: string,
    modelId: string,
    overrides: {
      vision: boolean | null;
      tools: boolean | null;
      contextWindow: number | null;
    },
  ) {
    this.providers.get(providerId);
    this.db
      .insert(modelSettings)
      .values({ providerId, modelId, ...overrides })
      .onConflictDoUpdate({
        target: [modelSettings.providerId, modelSettings.modelId],
        set: overrides,
      })
      .run();
  }

  /** Forgets cached model lists, for example after editing a provider. */
  invalidate(providerId?: string) {
    if (providerId) this.discovery.delete(providerId);
    else this.discovery.clear();
  }

  private describe(
    providerId: string,
    providerName: string,
    id: string,
    known: Map<string, KnownModel>,
    row: typeof modelSettings.$inferSelect | undefined,
  ): Model {
    const overrides: Model['overrides'] = {};
    if (row?.vision != null) overrides.vision = row.vision;
    if (row?.tools != null) overrides.tools = row.tools;
    if (row?.contextWindow != null) overrides.contextWindow = row.contextWindow;
    const metadata = known.get(id) ?? known.get(id.split('/').at(-1) ?? id);
    return {
      providerId,
      providerName,
      id,
      name: metadata?.name ?? id,
      // Most current open models support tool calls; vision must be known.
      vision: overrides.vision ?? metadata?.vision ?? false,
      tools: overrides.tools ?? metadata?.tools ?? true,
      contextWindow:
        overrides.contextWindow ??
        metadata?.contextWindow ??
        DEFAULT_CONTEXT_WINDOW,
      overrides,
    };
  }

  private discover(providerId: string) {
    const cached = this.discovery.get(providerId);
    if (cached && cached.expires > Date.now()) return cached.ids;
    const ids = this.providers.discoverModels(providerId);
    this.discovery.set(providerId, {
      expires: Date.now() + DISCOVERY_TTL_MS,
      ids,
    });
    ids.catch(() => this.discovery.delete(providerId));
    return ids;
  }

  private knownModels() {
    if (!this.options.modelsDevEnabled)
      return Promise.resolve(new Map<string, KnownModel>());
    if (this.metadata && this.metadata.expires > Date.now())
      return this.metadata.models;
    const models = fetchModelsDev(this.options.fetcher ?? fetch).catch(
      () => new Map<string, KnownModel>(),
    );
    this.metadata = { expires: Date.now() + METADATA_TTL_MS, models };
    return models;
  }
}

interface ModelsDevModel {
  id?: string;
  name?: string;
  tool_call?: boolean;
  limit?: { context?: number };
  modalities?: { input?: string[] };
}

/** Loads public model metadata from models.dev, keyed by model id. */
async function fetchModelsDev(fetcher: typeof fetch) {
  const response = await fetcher('https://models.dev/api.json', {
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error('models.dev unavailable');
  const body = (await response.json()) as Record<
    string,
    { models?: Record<string, ModelsDevModel> }
  >;
  const models = new Map<string, KnownModel>();
  for (const provider of Object.values(body)) {
    for (const model of Object.values(provider.models ?? {})) {
      if (!model.id || models.has(model.id)) continue;
      models.set(model.id, {
        ...(model.name ? { name: model.name } : {}),
        ...(model.tool_call !== undefined ? { tools: model.tool_call } : {}),
        ...(model.modalities?.input
          ? { vision: model.modalities.input.includes('image') }
          : {}),
        ...(model.limit?.context ? { contextWindow: model.limit.context } : {}),
      });
    }
  }
  return models;
}
