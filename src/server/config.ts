import { resolve } from 'node:path';
import { z } from 'zod';

const originSchema = z.string().transform((value, context) => {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || value !== url.origin) {
      throw new Error('Not an exact HTTP origin');
    }
    return value;
  } catch {
    context.addIssue({
      code: 'custom',
      message:
        'Expected an exact HTTP(S) origin, without a path or trailing slash',
    });
    return z.NEVER;
  }
});

const environmentSchema = z.object({
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATA_DIR: z.string().min(1).default('.data'),
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  SETUP_TOKEN: z.string().min(32).max(256).optional(),
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  MODELS_DEV_ENABLED: z.enum(['true', 'false']).default('true'),
  PARALLEL_API_KEY: z.string().min(1).max(4000).optional(),
  BRAVE_SEARCH_API_KEY: z.string().min(1).max(4000).optional(),
  SEARCH_RETENTION_CONFIRMED: z.enum(['true', 'false']).default('false'),
  EXTRACTION_EGRESS_CONFIRMED: z.enum(['true', 'false']).default('false'),
  EXTRACT_PARALLEL_URL: z.url({ protocol: /^https?$/ }).optional(),
  SEARCH_PARALLEL_URL: z.url({ protocol: /^https?$/ }).optional(),
  SEARCH_BRAVE_URL: z.url({ protocol: /^https?$/ }).optional(),
  ALLOWED_ORIGINS: z
    .string()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean),
    )
    .pipe(z.array(originSchema)),
});

export function readConfig(environment: NodeJS.ProcessEnv) {
  const result = environmentSchema.safeParse(environment);
  if (!result.success) {
    // Report fields and validation messages, never raw environment values.
    throw new Error(
      `Invalid server configuration: ${result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}`,
    );
  }
  const env = result.data;
  return {
    host: env.HOST,
    port: env.PORT,
    dataDir: resolve(env.DATA_DIR),
    production: env.NODE_ENV === 'production',
    cookieSecure:
      env.COOKIE_SECURE === undefined
        ? env.NODE_ENV === 'production'
        : env.COOKIE_SECURE === 'true',
    modelsDevEnabled: env.MODELS_DEV_ENABLED === 'true',
    webSearch: {
      parallelKey: env.PARALLEL_API_KEY,
      braveKey: env.BRAVE_SEARCH_API_KEY,
      retentionConfirmed: env.SEARCH_RETENTION_CONFIRMED === 'true',
      parallelUrl: env.SEARCH_PARALLEL_URL,
      extractionEgressConfirmed: env.EXTRACTION_EGRESS_CONFIRMED === 'true',
      extractParallelUrl: env.EXTRACT_PARALLEL_URL,
      braveUrl: env.SEARCH_BRAVE_URL,
    },
    setupToken: env.SETUP_TOKEN,
    allowedOrigins: env.ALLOWED_ORIGINS,
  };
}
