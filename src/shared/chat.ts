import { imageSourcesSchema } from './images.js';
import { z } from 'zod';
import { messageEvidenceSchema } from './evidence.js';
import { modelIdSchema } from './models.js';
import { webContextSchema } from './web-search.js';
import { documentContextSchema } from './documents.js';
import { mcpContextSchema } from './mcp.js';
import { modelToolCallSchema, toolPolicySchema } from './model-tools.js';
import {
  generationParametersSchema,
  conversationSettingsSchema,
  compactionSchema,
  contextSnapshotSchema,
  usageSchema,
} from './context.js';

// App-owned messages and durable run/tool state. No assistant-ui/AI SDK state
// is persisted or accepted as authoritative conversation history.
export const chatMessageSchema = z.object({
  id: z.uuid(),
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  evidence: messageEvidenceSchema.optional(),
  reasoning: z.string().max(32_000).optional(),
  toolCalls: z.array(modelToolCallSchema).max(3).optional(),
  // A retained pre-replacement answer remains inspectable but is not model context.
  outdated: z.boolean().optional(),
});
export const chatRunSchema = z.object({
  id: z.uuid(),
  status: z.enum(['running', 'completed', 'failed', 'cancelled']),
  awaitingFirstToken: z.boolean(),
  reasoning: z.string().max(32_000).optional(),
  toolCalls: z.array(modelToolCallSchema).max(3).optional(),
  replacesResponse: z.boolean(),
  error: z.string().optional(),
  finishReason: z.string().optional(),
  instructions: z.string().max(8000).optional(),
  parameters: generationParametersSchema.optional(),
  context: contextSnapshotSchema.optional(),
  usage: usageSchema.optional(),
  model: modelIdSchema.optional(),
  providerId: z.uuid().optional(),
});
export const conversationSchema = z.object({
  id: z.uuid(),
  revision: z.number().int().nonnegative(),
  title: z.string().max(120).optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  projectId: z.uuid().nullable().optional(),
  settings: conversationSettingsSchema.optional(),
  webSources: webContextSchema.nullable().optional(),
  documentSources: documentContextSchema.nullable().optional(),
  imageSources: imageSourcesSchema.nullable().optional(),
  mcpContext: mcpContextSchema.nullable().optional(),
  compaction: compactionSchema.nullable().optional(),
  toolPolicy: toolPolicySchema.optional(),
  toolHistory: z
    .array(z.object({ runId: z.uuid(), call: modelToolCallSchema }))
    .max(100)
    .optional(),
  messages: z.array(chatMessageSchema),
  run: chatRunSchema.nullable(),
});
const commandBase = {
  model: modelIdSchema.optional(),
  providerId: z.uuid().optional(),
  requestId: z.uuid(),
  revision: z.number().int().nonnegative(),
};
const prompt = z.string().trim().min(1).max(8_000);
export const chatCommandSchema = z.discriminatedUnion('action', [
  z
    .object({ ...commandBase, action: z.literal('send'), text: prompt })
    .strict(),
  z
    .object({ ...commandBase, action: z.literal('edit'), text: prompt })
    .strict(),
  z.object({ ...commandBase, action: z.literal('retry') }).strict(),
]);
export const stopCommandSchema = z.object({ runId: z.uuid() }).strict();
export type ChatMessage = z.infer<typeof chatMessageSchema>;
export type Conversation = z.infer<typeof conversationSchema>;
export type ChatCommand = z.infer<typeof chatCommandSchema>;
