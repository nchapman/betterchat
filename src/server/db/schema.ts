import { sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Only instance identity is persisted in the scaffold. Domain tables follow
// with their corresponding account and chat features, not speculative schemas.
export const instanceMetadata = sqliteTable('instance_metadata', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});
