import { z } from 'zod';
const endpoint = z
  .string()
  .max(2048)
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        ['http:', 'https:'].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        !url.hash &&
        !url.search
      );
    } catch {
      return false;
    }
  }, 'Use a trusted HTTP(S) endpoint without credentials, query, or fragment.');
export const mcpConnectionInputSchema = z
  .object({
    authType: z.enum(['header', 'oauth']).default('header'),
    oauthIssuer: z
      .string()
      .max(2048)
      .default('')
      .refine((v) => {
        if (!v) return true;
        try {
          const u = new URL(v);
          return (
            !u.search &&
            !u.hash &&
            !u.username &&
            !u.password &&
            (u.protocol === 'https:' ||
              (u.protocol === 'http:' &&
                ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))
          );
        } catch {
          return false;
        }
      }),
    oauthScopes: z
      .array(
        z
          .string()
          .min(1)
          .max(128)
          .regex(/^[\x21\x23-\x5b\x5d-\x7e]+$/),
      )
      .max(20)
      .default([]),
    name: z.string().trim().min(1).max(100),
    url: endpoint,
    scope: z.enum(['shared', 'personal']),
    enabled: z.boolean(),
    enabledTools: z.string().min(1).max(200).array().max(40),
    headerName: z.enum(['Authorization', 'X-API-Key']),
    secret: z
      .string()
      .max(4000)
      .refine((value) => !/[\r\n]/.test(value))
      .optional(),
    clearSecret: z.boolean().optional(),
  })
  .strict();
export const mcpConnectionSchema = mcpConnectionInputSchema
  .omit({ secret: true, clearSecret: true })
  .extend({
    url: endpoint.optional(),
    id: z.uuid(),
    hasSecret: z.boolean(),
    editable: z.boolean(),
  })
  .strict();
export const mcpCatalogSchema = z
  .object({
    tools: z
      .object({
        name: z.string(),
        description: z.string(),
        inputSchema: z.record(z.string(), z.unknown()),
      })
      .array(),
    resources: z
      .object({ uri: z.string(), name: z.string(), description: z.string() })
      .array(),
    resourceTemplates: z
      .object({
        uriTemplate: z.string().max(2048),
        name: z.string(),
        description: z.string(),
        variables: z.string().min(1).max(128).array().max(20),
      })
      .array()
      .max(40)
      .default([]),
    prompts: z
      .object({
        name: z.string(),
        description: z.string(),
        arguments: z
          .object({
            name: z.string(),
            description: z.string(),
            required: z.boolean(),
          })
          .array(),
      })
      .array(),
    limited: z.boolean(),
  })
  .strict();
export const mcpExecutionInputSchema = z
  .object({
    requestId: z.uuid(),
    connectionId: z.uuid(),
    kind: z.enum(['tool', 'resource', 'resource-template', 'prompt']),
    name: z.string().min(1).max(2048),
    arguments: z.record(z.string().max(128), z.json()),
    approved: z.literal(true),
  })
  .strict()
  .refine(
    (input) =>
      new TextEncoder().encode(JSON.stringify(input.arguments)).byteLength <=
      8000,
    'Arguments exceed 8,000 bytes.',
  );
export const mcpExecutionSchema = z
  .object({
    id: z.uuid(),
    connectionId: z.uuid(),
    connectionName: z.string().max(100),
    kind: z.enum(['tool', 'resource', 'resource-template', 'prompt']),
    name: z.string().max(2048),
    status: z.enum([
      'running',
      'completed',
      'failed',
      'cancelled',
      'interrupted',
      'archived',
    ]),
    createdAt: z.iso.datetime(),
    resourceUri: z.string().max(2048).optional(),
    text: z.string().max(16000),
    limited: z.boolean(),
    isError: z.boolean(),
    error: z.string().max(500).optional(),
  })
  .strict();
export const mcpContextSchema = z
  .object({
    executionId: z.uuid(),
    connectionName: z.string().max(100),
    kind: z.enum(['tool', 'resource', 'resource-template', 'prompt']),
    name: z.string().max(2048),
    resourceUri: z.string().max(2048).optional(),
    text: z.string().max(16000),
    limited: z.boolean(),
  })
  .strict();
export const mcpSelectionSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    executionId: z.uuid().nullable(),
  })
  .strict();
export type McpConnectionInput = z.input<typeof mcpConnectionInputSchema>;
export type McpConnection = z.infer<typeof mcpConnectionSchema>;
export type McpCatalog = z.infer<typeof mcpCatalogSchema>;
export type McpExecutionInput = z.infer<typeof mcpExecutionInputSchema>;
export type McpExecution = z.infer<typeof mcpExecutionSchema>;
export type McpContext = z.infer<typeof mcpContextSchema>;
