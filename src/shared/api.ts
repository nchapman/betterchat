/**
 * Types and request schemas shared by the server and the browser client.
 * Keep this file free of Node and DOM APIs.
 */
import type { UIMessage } from 'ai';
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Accounts

export type Role = 'owner' | 'member';

export interface User {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  instructions: string;
}

export interface Member {
  id: string;
  username: string;
  displayName: string;
  role: Role;
  createdAt: number;
}

const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9._-]{2,40}$/, 'Use 2–40 letters, numbers, dots, or dashes.');
export const passwordSchema = z
  .string()
  .min(8, 'Use at least 8 characters.')
  .max(256);
const displayName = z.string().trim().min(1).max(80);

export const signupSchema = z.object({
  username,
  displayName,
  password: passwordSchema,
});
export const loginSchema = z.object({
  username: z.string().trim().toLowerCase().min(1),
  password: z.string().min(1).max(256),
});
export const profileSchema = z.object({
  displayName: displayName.optional(),
  instructions: z.string().max(20_000).optional(),
});
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: passwordSchema,
});
export const memberCreateSchema = signupSchema;
export const memberPasswordSchema = z.object({ password: passwordSchema });

export interface SessionInfo {
  user: User | null;
  setupRequired: boolean;
}

/** Returned by setup and login: the account plus a bearer session token that
 * desktop and mobile clients send as `Authorization: Bearer <token>`. */
export interface AuthResult {
  user: User;
  token: string;
}

// ---------------------------------------------------------------------------
// Providers and models

export interface Provider {
  id: string;
  name: string;
  /** Only returned to the owner. */
  baseUrl?: string;
  hasApiKey?: boolean;
}

export const providerSchema = z.object({
  name: z.string().trim().min(1).max(80),
  baseUrl: z
    .url({ protocol: /^https?$/ })
    .transform((value) => value.replace(/\/+$/, '')),
  /** Omit to keep the existing key; send "" to clear it. */
  apiKey: z.string().max(4000).optional(),
});

export interface ModelCapabilities {
  vision: boolean;
  tools: boolean;
  contextWindow: number;
}

export interface Model extends ModelCapabilities {
  providerId: string;
  providerName: string;
  id: string;
  name: string;
  /** Capability fields set explicitly by the owner. */
  overrides: Partial<ModelCapabilities>;
}

export interface ModelList {
  models: Model[];
  /** The owner's choice for new chats when a user has no recent model. */
  defaultModel: ModelRef | null;
  /** Providers whose model list could not be loaded. */
  errors: { providerId: string; providerName: string; message: string }[];
}

export const modelSettingsSchema = z.object({
  providerId: z.string().min(1),
  modelId: z.string().min(1).max(300),
  vision: z.boolean().nullable(),
  tools: z.boolean().nullable(),
  contextWindow: z.number().int().min(512).max(10_000_000).nullable(),
});

export interface ModelRef {
  providerId: string;
  modelId: string;
}

export const defaultModelSchema = z.object({
  model: z
    .object({ providerId: z.string().min(1), modelId: z.string().min(1) })
    .nullable(),
});

// ---------------------------------------------------------------------------
// Web search

export type WebSearchProvider = 'brave' | 'parallel';

export interface WebSearchSettings {
  provider: WebSearchProvider | null;
  /** Never returned; `hasApiKey` reports whether one is stored. */
  hasApiKey: boolean;
}

export const webSearchSettingsSchema = z.object({
  provider: z.enum(['brave', 'parallel']).nullable(),
  apiKey: z.string().max(4000).optional(),
});

// ---------------------------------------------------------------------------
// Projects

export interface Project {
  id: string;
  name: string;
  instructions: string;
  providerId: string | null;
  modelId: string | null;
  createdAt: number;
}

export const projectSchema = z.object({
  name: z.string().trim().min(1).max(80),
  instructions: z.string().max(20_000).optional(),
  providerId: z.string().nullable().optional(),
  modelId: z.string().nullable().optional(),
});

// ---------------------------------------------------------------------------
// Chats

export interface MessageMetadata {
  createdAt?: number;
  providerId?: string;
  modelId?: string;
  inputTokens?: number;
  outputTokens?: number;
  /** Older messages left out of the request to fit the context window. */
  omittedMessages?: number;
  /** Why the reply ended early, when it failed. */
  error?: string;
}

export type ChatMessage = UIMessage<MessageMetadata>;

export interface ChatSummary {
  id: string;
  title: string;
  /** A background title request is currently in flight. */
  titlePending?: true;
  pinned: boolean;
  archived: boolean;
  projectId: string | null;
  updatedAt: number;
}

export interface Chat extends ChatSummary {
  providerId: string | null;
  modelId: string | null;
  /** Legacy value retained for older clients and exports; does not control tools. */
  webSearch: boolean;
  messages: ChatMessage[];
}

export interface ChatSearchResult extends ChatSummary {
  snippet: string;
}

export const chatUpdateSchema = z.object({
  title: z.string().trim().max(200).optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  projectId: z.string().nullable().optional(),
});

/** Body of `POST /api/chats/:id/messages`, built by the client transport. */
export interface SendMessageBody {
  message: ChatMessage;
  /** Id of the message the new one follows; null for the first message. */
  parentId: string | null;
  model: ModelRef;
  projectId: string | null;
}

/** Shape check only; message parts are validated by the AI SDK. */
export const sendMessageSchema = z.object({
  message: z.object({
    id: z.string().min(1).max(100),
    role: z.enum(['user', 'assistant']),
    parts: z.array(z.looseObject({ type: z.string() })).min(1),
    metadata: z.looseObject({}).optional(),
  }),
  parentId: z.string().nullable(),
  model: z.object({
    providerId: z.string().min(1),
    modelId: z.string().min(1),
  }),
  projectId: z.string().nullable(),
});

// ---------------------------------------------------------------------------
// Files

export interface FileInfo {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  hasText: boolean;
  projectId: string | null;
  createdAt: number;
}

// ---------------------------------------------------------------------------
// MCP

export type ToolPolicy = 'ask' | 'allow';

export interface McpServer {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  /** Header names only; values are never returned. */
  headerNames: string[];
  toolPolicies: Record<string, ToolPolicy>;
  /** True when OAuth tokens are stored for this server. */
  authorized: boolean;
}

export interface McpTool {
  name: string;
  description: string;
  policy: ToolPolicy;
}

export const mcpServerSchema = z.object({
  name: z.string().trim().min(1).max(80),
  url: z.url({ protocol: /^https?$/ }),
  enabled: z.boolean().optional(),
  /** Omit to keep existing headers. */
  headers: z.record(z.string().min(1), z.string()).optional(),
  toolPolicies: z.record(z.string(), z.enum(['ask', 'allow'])).optional(),
});

// ---------------------------------------------------------------------------
// Errors

export interface ApiErrorBody {
  error: string;
}
