import { z } from 'zod';
import { modelIdSchema } from './models.js';
import { generationParametersSchema } from './context.js';

export const projectInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    instructions: z.string().trim().max(8000).default(''),
    model: z.union([modelIdSchema, z.literal('')]).default(''),
    revision: z.number().int().nonnegative().optional(),
    parameters: generationParametersSchema.optional(),
  })
  .strict();
export const projectSchema = projectInputSchema.extend({
  id: z.uuid(),
  revision: z.number().int().nonnegative(),
});
export type Project = z.infer<typeof projectSchema>;
export type ProjectInput = z.infer<typeof projectInputSchema>;
export const createConversationSchema = z
  .object({ projectId: z.uuid().optional() })
  .strict();
