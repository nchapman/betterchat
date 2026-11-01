import { modelOverridesSchema } from '../../shared/models.js';
import { randomUUID } from 'node:crypto';
import { and, count, eq, or } from 'drizzle-orm';
import {
  providerInputSchema,
  type ProviderInput,
  type ProviderSummary,
} from '../../shared/providers.js';
import type { openDatabase } from '../db/database.js';
import { providers, users } from '../db/schema.js';
import { SecretBox } from './secret-box.js';
import { ModelCatalogService } from './model-catalog.js';

export class ProviderError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}
type Row = typeof providers.$inferSelect;
export class ProviderService {
  private readonly catalogs = new Map<string, ModelCatalogService>();
  constructor(
    private readonly db: ReturnType<typeof openDatabase>['db'],
    private readonly secrets: SecretBox,
    private readonly metadataEnabled = true,
  ) {}

  private actor(userId: string) {
    const user = this.db.select().from(users).where(eq(users.id, userId)).get();
    if (!user || user.disabledAt !== null)
      throw new ProviderError(403, 'Account is unavailable.');
    return user;
  }
  private visible(userId: string, id: string) {
    this.actor(userId);
    const row = this.db
      .select()
      .from(providers)
      .where(
        and(
          eq(providers.id, id),
          or(eq(providers.scope, 'shared'), eq(providers.ownerId, userId)),
        ),
      )
      .get();
    if (!row) throw new ProviderError(404, 'Provider connection not found.');
    return row;
  }
  private credentials(row: Row) {
    if (!row.credentials) return { apiKey: '', headers: {} };
    const value = JSON.parse(this.secrets.open(row.credentials, row.id)) as {
      apiKey?: string;
      headers?: Record<string, string>;
    };
    return { apiKey: value.apiKey ?? '', headers: value.headers ?? {} };
  }
  private summary(row: Row, userId: string): ProviderSummary {
    const user = this.actor(userId);
    const canManage =
      user.role === 'owner' &&
      (row.scope === 'shared' || row.ownerId === userId);
    return {
      id: row.id,
      name: row.name,
      scope: row.scope,
      model: row.model,
      canManage,
      hasCredentials: Boolean(row.credentials),
      ...(canManage
        ? {
            baseURL: row.baseURL,
            modelOverrides: modelOverridesSchema.parse(
              JSON.parse(row.modelOverrides),
            ),
          }
        : {}),
    };
  }
  list(userId: string) {
    this.actor(userId);
    return this.db
      .select()
      .from(providers)
      .where(or(eq(providers.scope, 'shared'), eq(providers.ownerId, userId)))
      .all()
      .map((row) => this.summary(row, userId));
  }
  save(userId: string, input: ProviderInput, id?: string) {
    // Private-network endpoints are trusted configuration. Until member egress
    // policies exist, only the instance owner may configure connections.
    if (this.actor(userId).role !== 'owner')
      throw new ProviderError(
        403,
        'Only the instance owner can configure provider endpoints.',
      );
    const parsed = providerInputSchema.safeParse(input);
    if (!parsed.success)
      throw new ProviderError(
        400,
        'Invalid provider connection fields or headers.',
      );
    const existing = id ? this.visible(userId, id) : undefined;
    if (existing && !this.summary(existing, userId).canManage)
      throw new ProviderError(404, 'Provider connection not found.');
    if (
      !existing &&
      this.db
        .select({ value: count() })
        .from(providers)
        .where(eq(providers.ownerId, userId))
        .get()!.value >= 32
    )
      throw new ProviderError(
        409,
        'Connection limit reached. Delete an unused connection.',
      );
    const value = parsed.data;
    const previous =
      existing && (value.apiKey === undefined || value.headers === undefined)
        ? this.credentials(existing)
        : { apiKey: '', headers: {} };
    const credentials = {
      apiKey: value.apiKey ?? previous.apiKey,
      headers: value.headers ?? previous.headers,
    };
    const connectionId = id ?? randomUUID();
    const now = Date.now();
    const row = {
      id: connectionId,
      ownerId: existing?.ownerId ?? userId,
      name: value.name,
      scope: value.scope,
      baseURL: value.baseURL.replace(/\/+$/, ''),
      model: value.model,
      modelOverrides:
        value.modelOverrides === undefined
          ? (existing?.modelOverrides ?? '[]')
          : JSON.stringify(value.modelOverrides),
      credentials:
        credentials.apiKey || Object.keys(credentials.headers).length
          ? this.secrets.seal(JSON.stringify(credentials), connectionId)
          : '',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    if (existing)
      this.db
        .update(providers)
        .set(row)
        .where(eq(providers.id, connectionId))
        .run();
    else this.db.insert(providers).values(row).run();
    this.catalogs.delete(connectionId);
    return this.summary(row, userId);
  }
  delete(userId: string, id: string) {
    const row = this.visible(userId, id);
    if (!this.summary(row, userId).canManage)
      throw new ProviderError(
        403,
        'Only the connection administrator can delete it.',
      );
    this.db.delete(providers).where(eq(providers.id, id)).run();
    this.catalogs.delete(id);
  }
  resolve(userId: string, id: string) {
    const row = this.visible(userId, id);
    return {
      baseURL: row.baseURL,
      model: row.model,
      modelOverrides: modelOverridesSchema.parse(
        JSON.parse(row.modelOverrides),
      ),
      ...this.credentials(row),
    };
  }
  async models(userId: string, id: string) {
    const config = this.resolve(userId, id);
    let catalog = this.catalogs.get(id);
    if (!catalog) {
      catalog = new ModelCatalogService({
        ...config,
        metadataEnabled: this.metadataEnabled,
      });
      this.catalogs.set(id, catalog);
    }
    return catalog.list();
  }
}
