import { z } from 'zod';

export const modelIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine(
    (value) =>
      [...value].every(
        (character) =>
          character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
      ),
    'Model IDs cannot contain control characters',
  );
const overrideFieldSchema = z.enum([
  'contextWindow',
  'imageInput',
  'toolCalling',
  'reasoning',
]);
const capabilitiesSchema = z.object({
  imageInput: z.boolean().optional(),
  toolCalling: z.boolean().optional(),
  reasoning: z.boolean().optional(),
});
const modelOverrideSchema = z
  .object({
    id: modelIdSchema,
    contextWindow: z.number().int().positive().max(10_000_000).optional(),
    ...capabilitiesSchema.shape,
  })
  .strict();
export const modelOverridesSchema = z
  .array(modelOverrideSchema)
  .max(32)
  .refine(
    (values) => new Set(values.map((value) => value.id)).size === values.length,
    'Model override IDs must be unique',
  );
export type ModelOverride = z.infer<typeof modelOverrideSchema>;
export const modelSummarySchema = z.object({
  id: modelIdSchema,
  name: z.string(),
  contextWindow: z.number().int().positive().optional(),
  capabilities: capabilitiesSchema.optional(),
  overrideFields: z.array(overrideFieldSchema).optional(),
  metadataSource: z.literal('models.dev').optional(),
});
export const modelCatalogSchema = z.object({
  defaultModel: modelIdSchema,
  models: z.array(modelSummarySchema).max(10_033),
  discoveryWarning: z.string().optional(),
  metadataStatus: z.enum(['available', 'unavailable']),
});
export type ModelSummary = z.infer<typeof modelSummarySchema>;
export type ModelCatalog = z.infer<typeof modelCatalogSchema>;
