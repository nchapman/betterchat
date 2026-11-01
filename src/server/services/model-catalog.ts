import { z } from 'zod';
import {
  modelIdSchema,
  type ModelCatalog,
  type ModelOverride,
  type ModelSummary,
} from '../../shared/models.js';

type ProviderConfig = {
  baseURL: string;
  model: string;
  apiKey?: string | undefined;
  metadataEnabled?: boolean;
  modelOverrides?: ModelOverride[];
  headers?: Record<string, string>;
};
const discoverySchema = z.object({
  data: z.array(z.object({ id: modelIdSchema })).max(10_000),
});
const metadataModelSchema = z.object({
  id: z.string(),
  name: z.string().max(500),
  limit: z
    .object({
      context: z.number().int().positive().optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
  tool_call: z.boolean().optional().catch(undefined),
  reasoning: z.boolean().optional().catch(undefined),
  modalities: z
    .object({ input: z.array(z.string()).optional().catch(undefined) })
    .optional()
    .catch(undefined),
});
const metadataSchema = z.record(
  z.string(),
  z.object({ models: z.record(z.string(), z.unknown()) }),
);

// Provider keys are only attached to the trusted operator-configured endpoint.
// The public metadata fetch never receives provider credentials or model prompts.
async function boundedJson(
  fetcher: typeof fetch,
  url: string,
  headers: Record<string, string>,
  limit: number,
) {
  const signal = AbortSignal.timeout(5_000);
  const response = await fetcher(url, { headers, redirect: 'error', signal });
  if (!response.ok || !response.body)
    throw new Error('Model catalog unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('Model catalog exceeds size limit');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

export class ModelCatalogService {
  private cached: { value: ModelCatalog; expiresAt: number } | undefined;
  private pending: Promise<ModelCatalog> | undefined;
  constructor(
    private readonly config: ProviderConfig,
    private readonly fetcher: typeof fetch = globalThis.fetch,
    private readonly now: () => number = Date.now,
  ) {}

  get defaultModel() {
    return this.config.model;
  }

  list(): Promise<ModelCatalog> {
    if (this.cached && this.cached.expiresAt > this.now())
      return Promise.resolve(this.cached.value);
    if (this.pending) return this.pending;
    this.pending = this.load()
      .then((value) => {
        this.cached = { value, expiresAt: this.now() + 60_000 };
        return value;
      })
      .finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }

  private async load(): Promise<ModelCatalog> {
    const [discovered, metadata] = await Promise.allSettled([
      boundedJson(
        this.fetcher,
        `${this.config.baseURL.replace(/\/+$/, '')}/models`,
        {
          ...this.config.headers,
          Accept: 'application/json',
          ...(this.config.apiKey
            ? { Authorization: `Bearer ${this.config.apiKey}` }
            : {}),
        },
        2_000_000,
      ).then((body) => discoverySchema.parse(body)),
      this.config.metadataEnabled === false
        ? Promise.reject(new Error('Metadata disabled'))
        : boundedJson(
            this.fetcher,
            'https://models.dev/api.json',
            { Accept: 'application/json' },
            20_000_000,
          ).then((body) => metadataSchema.parse(body)),
    ]);
    const overrides = new Map(
      (this.config.modelOverrides ?? []).map((value) => [value.id, value]),
    );
    const ids = new Set([this.config.model, ...overrides.keys()]);
    if (discovered.status === 'fulfilled')
      for (const model of discovered.value.data) ids.add(model.id);
    const matches = new Map<string, z.infer<typeof metadataModelSchema>[]>();
    if (metadata.status === 'fulfilled') {
      for (const provider of Object.values(metadata.value)) {
        for (const raw of Object.values(provider.models)) {
          const parsed = metadataModelSchema.safeParse(raw);
          if (!parsed.success || !ids.has(parsed.data.id)) continue;
          matches.set(parsed.data.id, [
            ...(matches.get(parsed.data.id) ?? []),
            parsed.data,
          ]);
        }
      }
    }
    const models: ModelSummary[] = [...ids].map((id) => {
      const candidates = matches.get(id) ?? [];
      // Cross-provider name collisions are not evidence of matching capability.
      const match = candidates.length === 1 ? candidates[0] : undefined;
      const override = overrides.get(id);
      const capabilities: NonNullable<ModelSummary['capabilities']> = {};
      const imageInput = match?.modalities?.input;
      if (imageInput !== undefined)
        capabilities.imageInput = imageInput.includes('image');
      if (match?.tool_call !== undefined)
        capabilities.toolCalling = match.tool_call;
      if (match?.reasoning !== undefined)
        capabilities.reasoning = match.reasoning;
      const overrideFields: NonNullable<ModelSummary['overrideFields']> = [];
      for (const field of [
        'contextWindow',
        'imageInput',
        'toolCalling',
        'reasoning',
      ] as const) {
        if (override?.[field] === undefined) continue;
        overrideFields.push(field);
        if (field !== 'contextWindow') capabilities[field] = override[field];
      }
      const contextWindow = override?.contextWindow ?? match?.limit?.context;
      return {
        id,
        name: match?.name ?? id,
        ...(match ? { metadataSource: 'models.dev' as const } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        ...(Object.keys(capabilities).length ? { capabilities } : {}),
        ...(overrideFields.length ? { overrideFields } : {}),
      };
    });
    return {
      defaultModel: this.config.model,
      models,
      metadataStatus:
        metadata.status === 'fulfilled' ? 'available' : 'unavailable',
      ...(discovered.status === 'rejected'
        ? {
            discoveryWarning:
              'Model discovery is unavailable. Use the configured default or enter a model ID manually.',
          }
        : {}),
    };
  }
}
