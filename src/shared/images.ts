import { z } from 'zod';
import { documentNameSchema } from './documents.js';
const hash = z.string().regex(/^[a-fA-F0-9]{64}$/);
const bytes = z.number().int().min(1).max(2_000_000);
export const IMAGE_TOKEN_RESERVE = 2048;
export const imageSourceSchema = z
  .object({
    documentId: z.uuid(),
    name: documentNameSchema,
    sha256: hash,
    bytes,
    mediaType: z.enum(['image/png', 'image/jpeg']),
    normalized: z
      .object({
        sha256: hash,
        bytes,
        width: z.number().int().min(1).max(1024),
        height: z.number().int().min(1).max(1024),
      })
      .strict()
      .optional(),
  })
  .strict();
export type ImageSource = z.infer<typeof imageSourceSchema>;
export const imageSourcesSchema = z
  .array(imageSourceSchema)
  .max(4)
  .refine(
    (sources) =>
      new Set(sources.map((source) => source.documentId)).size ===
      sources.length,
    'Image IDs must be unique',
  );
