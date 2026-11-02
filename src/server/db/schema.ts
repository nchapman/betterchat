import { sql } from 'drizzle-orm';
import {
  index,
  primaryKey,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

// Keep durable domain data in SQLite beside the account/session identity.
export const instanceMetadata = sqliteTable('instance_metadata', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    username: text('username').notNull(),
    displayName: text('display_name').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role', { enum: ['owner', 'member'] }).notNull(),
    disabledAt: integer('disabled_at'),
    mustChangePassword: integer('must_change_password', { mode: 'boolean' })
      .notNull()
      .default(false),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('users_username_ci_unique').on(sql`lower(${table.username})`),
  ],
);

export const sessions = sqliteTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    csrfToken: text('csrf_token').notNull(),
    createdAt: integer('created_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
  },
  (table) => [
    index('sessions_user_id_idx').on(table.userId),
    index('sessions_expires_at_idx').on(table.expiresAt),
  ],
);

export const conversations = sqliteTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    state: text('state').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('conversations_owner_updated_idx').on(table.ownerId, table.updatedAt),
  ],
);

export const chatCommands = sqliteTable(
  'chat_commands',
  {
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    hash: text('hash').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('chat_commands_conversation_request_unique').on(
      table.conversationId,
      table.requestId,
    ),
  ],
);

export const providers = sqliteTable(
  'providers',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    scope: text('scope', { enum: ['shared', 'personal'] }).notNull(),
    name: text('name').notNull(),
    baseURL: text('base_url').notNull(),
    model: text('model').notNull(),
    credentials: text('credentials').notNull(),
    modelOverrides: text('model_overrides').notNull().default('[]'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('providers_owner_scope_idx').on(table.ownerId, table.scope),
  ],
);

export const projects = sqliteTable(
  'projects',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    instructions: text('instructions').notNull(),
    model: text('model').notNull(),
    parameters: text('parameters').notNull().default('{}'),
    revision: integer('revision').notNull().default(0),
  },
  (table) => [index('projects_owner_id_idx').on(table.ownerId)],
);

export const backupImports = sqliteTable(
  'backup_imports',
  {
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    hash: text('hash').notNull(),
    result: text('result').notNull(),
  },
  (table) => [
    uniqueIndex('backup_imports_owner_request_unique').on(
      table.ownerId,
      table.requestId,
    ),
  ],
);

export const preferences = sqliteTable('preferences', {
  ownerId: text('owner_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  state: text('state').notNull(),
});

export const documents = sqliteTable(
  'documents',
  {
    id: text('id').primaryKey(),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    projectId: text('project_id').references(() => projects.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    bytes: integer('bytes').notNull(),
    sha256: text('sha256').notNull(),
    content: text('content').notNull().default(''),
    originalBase64: text('original_base64'),
    storageVersion: integer('storage_version').notNull().default(0),
    derivedSha256: text('derived_sha256'),
    extractionVersion: integer('extraction_version'),
    queuedAt: integer('queued_at').notNull().default(0),
    status: text('status', {
      enum: [
        'queued',
        'processing',
        'ready',
        'failed',
        'cancelled',
        'interrupted',
      ],
    })
      .notNull()
      .default('ready'),
    error: text('error'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('documents_owner_idx').on(table.ownerId)],
);

export type UserRow = typeof users.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type ConversationRow = typeof conversations.$inferSelect;

export const mcpConnections = sqliteTable('mcp_connections', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  url: text('url').notNull(),
  scope: text('scope', { enum: ['shared', 'personal'] }).notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull(),
  enabledTools: text('enabled_tools').notNull(),
  headerName: text('header_name', {
    enum: ['Authorization', 'X-API-Key'],
  }).notNull(),
  authType: text('auth_type', { enum: ['header', 'oauth'] })
    .notNull()
    .default('header'),
  oauthIssuer: text('oauth_issuer').notNull().default(''),
  oauthScopes: text('oauth_scopes').notNull().default('[]'),
  authGeneration: integer('auth_generation').notNull().default(0),
  secret: text('secret').notNull(),
});
export const mcpExecutions = sqliteTable(
  'mcp_executions',
  {
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    id: text('id').notNull(),
    hash: text('hash').notNull(),
    record: text('record').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('mcp_execution_owner_request').on(table.ownerId, table.id),
  ],
);

export const documentGarbage = sqliteTable('document_garbage', {
  id: text('id').primaryKey(),
});

export const conversationSummaries = sqliteTable(
  'conversation_summaries',
  {
    id: text('id')
      .primaryKey()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    ownerId: text('owner_id').notNull(),
    revision: integer('revision').notNull(),
    title: text('title'),
    firstUserText: text('first_user_text'),
    pinned: integer('pinned', { mode: 'boolean' }).notNull(),
    archived: integer('archived', { mode: 'boolean' }).notNull(),
    projectId: text('project_id'),
    runStatus: text('run_status', {
      enum: ['running', 'completed', 'failed', 'cancelled'],
    }),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [
    index('summaries_owner_history_idx').on(
      t.ownerId,
      t.archived,
      t.pinned,
      t.updatedAt,
      t.id,
    ),
    index('summaries_owner_project_idx').on(
      t.ownerId,
      t.archived,
      t.projectId,
      t.pinned,
      t.updatedAt,
      t.id,
    ),
  ],
);

export const mcpOAuthGrants = sqliteTable(
  'mcp_oauth_grants',
  {
    connectionId: text('connection_id')
      .notNull()
      .references(() => mcpConnections.id, { onDelete: 'cascade' }),
    ownerId: text('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    authGeneration: integer('auth_generation').notNull(),
    grantVersion: text('grant_version').notNull(),
    sealed: text('sealed').notNull(),
    expiresAt: integer('expires_at'),
  },
  (t) => [primaryKey({ columns: [t.connectionId, t.ownerId] })],
);
