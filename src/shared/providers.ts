import { z } from 'zod';
import { modelIdSchema, modelOverridesSchema } from './models.js';

const safeHeader = z
  .string()
  .regex(/^[A-Za-z0-9-]+$/)
  .refine((name) => {
    const lower = name.toLowerCase();
    return (
      ![
        'host',
        'cookie',
        'authorization',
        'connection',
        'content-length',
        'transfer-encoding',
        'content-type',
        'accept',
        'upgrade',
        'proxy-authorization',
      ].includes(lower) &&
      !lower.startsWith('sec-') &&
      !lower.startsWith('proxy-')
    );
  }, 'Use the API key field for authorization; transport and cookie headers are not allowed.');
export const providerInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    scope: z.enum(['shared', 'personal']),
    baseURL: z.url().refine((value) => {
      const url = new URL(value);
      return (
        ['http:', 'https:'].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    }, 'Use an HTTP(S) base URL without embedded credentials, query, or fragment.'),
    model: modelIdSchema,
    modelOverrides: modelOverridesSchema.optional(),
    apiKey: z
      .string()
      .max(4000)
      .refine((value) => !value.includes('\r') && !value.includes('\n'))
      .optional(),
    headers: z
      .record(
        safeHeader,
        z
          .string()
          .max(4000)
          .refine((value) => !value.includes('\r') && !value.includes('\n')),
      )
      .refine((value) => Object.keys(value).length <= 16)
      .optional(),
  })
  .strict();
export const providerSummarySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  scope: z.enum(['shared', 'personal']),
  model: modelIdSchema,
  canManage: z.boolean(),
  hasCredentials: z.boolean(),
  // Only administrators/creators see connection addresses. Header values and
  // API keys are never returned, even to their creator.
  baseURL: z.string().optional(),
  modelOverrides: modelOverridesSchema.optional(),
});
export type ProviderInput = z.infer<typeof providerInputSchema>;
export type ProviderSummary = z.infer<typeof providerSummarySchema>;
