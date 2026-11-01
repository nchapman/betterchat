import { z } from 'zod';
export const searchProviderSchema = z.enum(['parallel', 'brave']);
export type SearchProvider = z.infer<typeof searchProviderSchema>;
export const sourceUrlSchema = z
  .string()
  .max(2000)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        ['https:', 'http:'].includes(url.protocol) &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  }, 'Expected an absolute HTTP(S) URL without credentials.');
export const webSourceSchema = z
  .object({
    id: z.uuid(),
    title: z.string().max(300),
    url: sourceUrlSchema,
    excerpt: z.string().max(1800),
    truncated: z.boolean(),
  })
  .strict();
export const webContextSchema = z
  .object({
    id: z.uuid(),
    provider: searchProviderSchema,
    query: z.string().min(1).max(200),
    searchedAt: z.iso.datetime(),
    sources: webSourceSchema.array().max(5),
    limited: z.boolean(),
    extraction: z
      .object({
        requestedUrl: sourceUrlSchema,
        checkedUrls: sourceUrlSchema.array().min(1).max(4),
      })
      .strict()
      .optional(),
  })
  .strict();
export type WebContext = z.infer<typeof webContextSchema>;
export const webSearchInputSchema = z
  .object({
    provider: searchProviderSchema,
    query: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((value) => value.split(/\s+/).length <= 50),
  })
  .strict();
export const webSelectionSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    selection: z
      .object({
        searchId: z.uuid(),
        sourceIds: z
          .uuid()
          .array()
          .min(1)
          .max(5)
          .refine((ids) => new Set(ids).size === ids.length),
      })
      .strict()
      .nullable(),
  })
  .strict();
export const webCapabilitiesSchema = z.object({
  parallel: z.boolean(),
  brave: z.boolean(),
  retentionConfirmed: z.boolean(),
  urlReading: z.boolean(),
});

export const webExtractInputSchema = z
  .object({ url: sourceUrlSchema })
  .strict();
