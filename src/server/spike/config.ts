import { z } from 'zod';

const providerUrl = z.url().refine((value) => {
  const url = new URL(value);
  return (
    ['http:', 'https:'].includes(url.protocol) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  );
}, 'Use an HTTP(S) base URL without embedded credentials, query, or fragment');
const schema = z.object({
  CHAT_SPIKE_TOKEN: z
    .string()
    .min(32)
    .max(256)
    .regex(/^[A-Za-z0-9_-]+$/),
  CHAT_SPIKE_PROVIDER_URL: providerUrl,
  CHAT_SPIKE_MODEL: z.string().trim().min(1).max(200),
  CHAT_SPIKE_API_KEY: z.string().optional(),
});

export function readSpikeConfig(env: NodeJS.ProcessEnv) {
  if (!env.CHAT_SPIKE_ENABLED || env.CHAT_SPIKE_ENABLED === 'false')
    return undefined;
  if (env.CHAT_SPIKE_ENABLED !== 'true')
    throw new Error('CHAT_SPIKE_ENABLED must be true or false');
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new Error(
      `Invalid chat spike configuration: ${result.error.issues.map((issue) => issue.path.join('.')).join(', ')}`,
    );
  }
  return {
    token: result.data.CHAT_SPIKE_TOKEN,
    baseURL: result.data.CHAT_SPIKE_PROVIDER_URL,
    model: result.data.CHAT_SPIKE_MODEL,
    apiKey: result.data.CHAT_SPIKE_API_KEY,
  };
}
export type SpikeConfig = NonNullable<ReturnType<typeof readSpikeConfig>>;
