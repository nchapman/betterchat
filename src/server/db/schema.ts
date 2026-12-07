import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core';

const id = () => text('id').primaryKey();
const createdAt = () =>
  integer('created_at', { mode: 'timestamp_ms' })
    .notNull()
    .default(sql`(unixepoch('subsec') * 1000)`);
const json = <T>(name: string) => text(name, { mode: 'json' }).$type<T>();

export const users = sqliteTable('users', {
  id: id(),
  username: text('username').notNull().unique(),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: text('role', { enum: ['owner', 'member'] }).notNull(),
  /** Default system instructions for this user's chats. */
  instructions: text('instructions').notNull().default(''),
  createdAt: createdAt(),
});

export const sessions = sqliteTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

export const providers = sqliteTable('providers', {
  id: id(),
  name: text('name').notNull(),
  baseUrl: text('base_url').notNull(),
  apiKey: text('api_key').notNull().default(''),
  createdAt: createdAt(),
});

/** Owner overrides for model capabilities that discovery cannot report. */
export const modelSettings = sqliteTable(
  'model_settings',
  {
    providerId: text('provider_id')
      .notNull()
      .references(() => providers.id, { onDelete: 'cascade' }),
    modelId: text('model_id').notNull(),
    vision: integer('vision', { mode: 'boolean' }),
    tools: integer('tools', { mode: 'boolean' }),
    contextWindow: integer('context_window'),
  },
  (t) => [primaryKey({ columns: [t.providerId, t.modelId] })],
);

/** Instance-wide key/value settings (for example the web search provider). */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: json<unknown>('value').notNull(),
});

export const projects = sqliteTable(
  'projects',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    instructions: text('instructions').notNull().default(''),
    providerId: text('provider_id'),
    modelId: text('model_id'),
    createdAt: createdAt(),
  },
  (t) => [index('projects_user_idx').on(t.userId)],
);

export const chats = sqliteTable(
  'chats',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: text('project_id').references(() => projects.id, {
      onDelete: 'set null',
    }),
    title: text('title').notNull().default(''),
    titleEligible: integer('title_eligible', { mode: 'boolean' })
      .notNull()
      .default(false),
    titleToken: text('title_token'),
    pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
    archived: integer('archived', { mode: 'boolean' }).notNull().default(false),
    providerId: text('provider_id'),
    modelId: text('model_id'),
    webSearch: integer('web_search', { mode: 'boolean' })
      .notNull()
      .default(false),
    createdAt: createdAt(),
    updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
  },
  (t) => [index('chats_user_updated_idx').on(t.userId, t.updatedAt)],
);

export const messages = sqliteTable(
  'messages',
  {
    id: id(),
    chatId: text('chat_id')
      .notNull()
      .references(() => chats.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    role: text('role', { enum: ['system', 'user', 'assistant'] }).notNull(),
    /** AI SDK UIMessage parts. */
    parts: json<unknown[]>('parts').notNull(),
    metadata: json<Record<string, unknown>>('metadata'),
    /** Plain text of the message, kept for full-text search. */
    text: text('text').notNull().default(''),
    createdAt: createdAt(),
  },
  (t) => [index('messages_chat_position_idx').on(t.chatId, t.position)],
);

export const files = sqliteTable(
  'files',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** Set for project knowledge files. */
    projectId: text('project_id').references(() => projects.id, {
      onDelete: 'cascade',
    }),
    name: text('name').notNull(),
    mediaType: text('media_type').notNull(),
    size: integer('size').notNull(),
    /** Extracted text, or null when the file has none (for example a photo). */
    text: text('text'),
    createdAt: createdAt(),
  },
  (t) => [index('files_user_idx').on(t.userId, t.projectId)],
);

/** Passages of extracted file text, indexed for full-text retrieval. */
export const fileChunks = sqliteTable(
  'file_chunks',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    fileId: text('file_id')
      .notNull()
      .references(() => files.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    text: text('text').notNull(),
  },
  (t) => [index('file_chunks_file_idx').on(t.fileId, t.position)],
);

export type ToolPolicy = 'ask' | 'allow';

export const mcpServers = sqliteTable(
  'mcp_servers',
  {
    id: id(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    url: text('url').notNull(),
    /** Optional static headers, for example an Authorization header. */
    headers: json<Record<string, string>>('headers').notNull().default({}),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    /** Per-tool approval policy; tools not listed default to "ask". */
    toolPolicies: json<Record<string, ToolPolicy>>('tool_policies')
      .notNull()
      .default({}),
    /** OAuth client registration, tokens, and in-flight PKCE verifier. */
    oauth: json<Record<string, unknown>>('oauth').notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index('mcp_servers_user_idx').on(t.userId)],
);

export type UserRow = typeof users.$inferSelect;
export type ProviderRow = typeof providers.$inferSelect;
export type ProjectRow = typeof projects.$inferSelect;
export type ChatRow = typeof chats.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type FileRow = typeof files.$inferSelect;
export type McpServerRow = typeof mcpServers.$inferSelect;
