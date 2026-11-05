import { resolve } from 'node:path';
import { z } from 'zod';

const environmentSchema = z.object({
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATA_DIR: z.string().min(1).default('.data'),
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  /** Set to "true" when the app is served over HTTPS. */
  COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  /** Set to "false" to skip fetching model metadata from models.dev. */
  MODELS_DEV_ENABLED: z.enum(['true', 'false']).default('true'),
});

export type Config = ReturnType<typeof readConfig>;

export function readConfig(environment: NodeJS.ProcessEnv) {
  const result = environmentSchema.safeParse(environment);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid server configuration: ${issues}`);
  }
  const env = result.data;
  return {
    host: env.HOST,
    port: env.PORT,
    dataDir: resolve(env.DATA_DIR),
    production: env.NODE_ENV === 'production',
    secureCookies: env.COOKIE_SECURE === 'true',
    modelsDevEnabled: env.MODELS_DEV_ENABLED === 'true',
  };
}
