import { z } from 'zod';
export const MAX_DOCUMENT_BYTES = 2_000_000;
export const MAX_TEXT_DOCUMENT_BYTES = 128_000;
export const TEXT_EXTENSIONS = [
  'txt',
  'md',
  'csv',
  'json',
  'jsonl',
  'ts',
  'tsx',
  'js',
  'jsx',
  'py',
  'go',
  'rs',
  'java',
  'c',
  'h',
  'cpp',
  'css',
  'html',
  'xml',
  'yaml',
  'yml',
  'sql',
  'sh',
  'log',
];
export const SUPPORTED_DOCUMENT_EXTENSIONS = [
  ...TEXT_EXTENSIONS,
  'pdf',
  'docx',
  'xlsx',
  'png',
  'jpg',
  'jpeg',
];
export function isRichDocument(name: string) {
  return ['pdf', 'docx', 'xlsx', 'png', 'jpg', 'jpeg'].includes(
    name.split('.').at(-1)?.toLowerCase() ?? '',
  );
}
export const documentNameSchema = z
  .string()
  .min(1)
  .max(160)
  .refine(
    (value) =>
      !/[\\/]/.test(value) &&
      ![...value].some((char) => char.codePointAt(0)! < 32),
    'Invalid filename.',
  );
export const documentSchema = z
  .object({
    id: z.uuid(),
    name: documentNameSchema,
    bytes: z.number().int().min(1).max(MAX_DOCUMENT_BYTES),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    projectId: z.uuid().nullable(),
    createdAt: z.iso.datetime(),
    status: z
      .enum([
        'queued',
        'processing',
        'ready',
        'failed',
        'cancelled',
        'interrupted',
      ])
      .default('ready'),
    error: z.string().optional(),
  })
  .strict();
export const documentRecordSchema = documentSchema
  .extend({
    content: z
      .string()
      .refine(
        (value) =>
          new TextEncoder().encode(value).length <= MAX_TEXT_DOCUMENT_BYTES,
      ),
    originalBase64: z
      .string()
      .max(Math.ceil(MAX_DOCUMENT_BYTES / 3) * 4)
      .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)
      .refine(
        (value) => !value.endsWith('==') || 'AQgw'.includes(value.at(-3)!),
      )
      .refine(
        (value) =>
          !value.endsWith('=') ||
          value.endsWith('==') ||
          'AEIMQUYcgkosw048'.includes(value.at(-2)!),
      )
      .optional(),
  })
  .strict()
  .refine((value) => value.status !== 'ready' || value.content.length > 0);
export const documentSourceSchema = z
  .object({
    documentId: z.uuid(),
    name: documentNameSchema,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    text: z.string().min(1).max(1800),
  })
  .strict();
export const documentContextSchema = z
  .object({
    query: z.string().max(200),
    sources: documentSourceSchema.array().max(8),
    limited: z.boolean(),
  })
  .strict();
export const documentQuerySchema = z
  .object({
    documentIds: z
      .uuid()
      .array()
      .min(1)
      .max(5)
      .refine((ids) => new Set(ids).size === ids.length),
    query: z.string().trim().max(200),
  })
  .strict();
export const documentSelectionSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    selection: documentQuerySchema.nullable(),
  })
  .strict();
export type DocumentInfo = z.infer<typeof documentSchema>;
export type DocumentRecord = z.infer<typeof documentRecordSchema>;
export type DocumentContext = z.infer<typeof documentContextSchema>;
export type DocumentQuery = z.infer<typeof documentQuerySchema>;
