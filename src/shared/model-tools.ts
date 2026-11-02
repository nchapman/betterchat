import { z } from 'zod';
import { messageEvidenceSchema, type MessageEvidence } from './evidence.js';

export const MAX_MODEL_TOOL_CALLS = 3;
export const MAX_MODEL_TOOLS = 6;
export const TOOL_RESULT_TOKEN_RESERVE = 4096;
const argumentsSchema = z
  .record(z.string(), z.unknown())
  .refine(
    (value) => JSON.stringify(value).length <= 8000,
    'Tool arguments exceed 8000 characters.',
  );
export const toolPolicySchema = z
  .object({
    enabled: z.boolean(),
    toolIds: z.array(z.string().min(1).max(300)).max(MAX_MODEL_TOOLS),
  })
  .strict()
  .refine(
    (value) => new Set(value.toolIds).size === value.toolIds.length,
    'Duplicate tool selections.',
  );
export type ToolPolicy = z.infer<typeof toolPolicySchema>;
export const providerToolCallSchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    arguments: argumentsSchema,
  })
  .strict();
export type ProviderToolCall = z.infer<typeof providerToolCallSchema>;
export const modelToolDefinitionSchema = z
  .object({
    id: z.string().min(1).max(300),
    name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    title: z.string().min(1).max(200),
    description: z.string().max(4000),
    inputSchema: z
      .record(z.string(), z.unknown())
      .refine((value) => JSON.stringify(value).length <= 16000),
  })
  .strict();
export type ModelToolDefinition = z.infer<typeof modelToolDefinitionSchema>;
export const modelToolCallSchema = z
  .object({
    id: z.uuid(),
    modelCallId: z.string().min(1).max(128),
    name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    toolId: z.string().min(1).max(300),
    title: z.string().min(1).max(200),
    arguments: argumentsSchema,
    status: z.enum([
      'awaiting-approval',
      'approved',
      'running',
      'completed',
      'denied',
      'failed',
      'cancelled',
      'interrupted',
    ]),
    result: z.string().max(16000).optional(),
    evidence: messageEvidenceSchema.optional(),
    error: z.string().max(500).optional(),
  })
  .strict();
export type ModelToolCall = z.infer<typeof modelToolCallSchema>;
export const toolApprovalSchema = z
  .object({ runId: z.uuid(), callId: z.uuid(), approved: z.boolean() })
  .strict();
export const toolPolicyUpdateSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    policy: toolPolicySchema,
  })
  .strict();
export type ModelToolTurn = {
  call: ProviderToolCall;
  result: string;
  text?: string;
};
export type ModelToolResult = { text: string; evidence?: MessageEvidence };
export type ModelToolRuntime = {
  definitions: ModelToolDefinition[];
  validate: () => void;
  execute: (
    call: ProviderToolCall,
    signal: AbortSignal,
    executionId: string,
  ) => Promise<ModelToolResult>;
};
