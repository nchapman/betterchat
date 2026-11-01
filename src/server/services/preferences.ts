import { eq } from 'drizzle-orm';
import { preferencesSchema, type Preferences } from '../../shared/context.js';
import type { openDatabase } from '../db/database.js';
import { preferences } from '../db/schema.js';
import { ChatError } from '../spike/conversations.js';

export class PreferenceService {
  constructor(private readonly db: ReturnType<typeof openDatabase>['db']) {}
  get(ownerId: string): Preferences {
    const row = this.db
      .select()
      .from(preferences)
      .where(eq(preferences.ownerId, ownerId))
      .get();
    return row
      ? preferencesSchema.parse(JSON.parse(row.state))
      : { revision: 0, instructions: '', model: '', parameters: {} };
  }
  save(ownerId: string, input: Preferences) {
    const parsed = preferencesSchema.parse(input);
    return this.db.transaction(() => {
      if (this.get(ownerId).revision !== parsed.revision)
        throw new ChatError(
          409,
          'Global defaults changed. Reload before saving.',
        );
      const state = { ...parsed, revision: parsed.revision + 1 };
      this.db
        .insert(preferences)
        .values({ ownerId, state: JSON.stringify(state) })
        .onConflictDoUpdate({
          target: preferences.ownerId,
          set: { state: JSON.stringify(state) },
        })
        .run();
      return state;
    });
  }
}
