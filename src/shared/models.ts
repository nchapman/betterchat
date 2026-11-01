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
export const modelSummarySchema = z.object({
  id: modelIdSchema,
  name: z.string(),
  contextWindow: z.number().int().positive().optional(),
  metadataSource: z.literal('models.dev').optional(),
});
export const modelCatalogSchema = z.object({
  defaultModel: modelIdSchema,
  models: z.array(modelSummarySchema).max(10_001),
  discoveryWarning: z.string().optional(),
  metadataStatus: z.enum(['available', 'unavailable']),
});
export type ModelSummary = z.infer<typeof modelSummarySchema>;
export type ModelCatalog = z.infer<typeof modelCatalogSchema>;
