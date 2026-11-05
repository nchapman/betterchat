import { eq } from 'drizzle-orm';
import type { WebSearchProvider } from '../../shared/api.js';
import type { Db } from '../db/index.js';
import { settings } from '../db/schema.js';

export interface WebSearchConfig {
  provider: WebSearchProvider | null;
  apiKey: string;
}

const WEB_SEARCH_KEY = 'web_search';

/** Instance-wide settings stored as JSON values. */
export class SettingsService {
  constructor(private readonly db: Db) {}

  private read<T>(key: string, fallback: T): T {
    const row = this.db
      .select()
      .from(settings)
      .where(eq(settings.key, key))
      .get();
    return row ? (row.value as T) : fallback;
  }

  private write(key: string, value: unknown) {
    this.db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } })
      .run();
  }

  webSearch(): WebSearchConfig {
    return this.read<WebSearchConfig>(WEB_SEARCH_KEY, {
      provider: null,
      apiKey: '',
    });
  }

  setWebSearch(provider: WebSearchProvider | null, apiKey?: string) {
    const current = this.webSearch();
    this.write(WEB_SEARCH_KEY, {
      provider,
      apiKey: apiKey ?? current.apiKey,
    });
  }
}
