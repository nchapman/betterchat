import { z } from 'zod';

export const API_VERSION = 1;
export const API_PATH = `/api/v${API_VERSION}`;

export const serverInfoSchema = z.object({
  name: z.literal('BetterChat'),
  apiVersion: z.literal(API_VERSION),
  serverId: z.uuid(),
  status: z.enum(['scaffold', 'streaming-spike']),
  // Advertise only implemented capabilities; authentication comes next.
  capabilities: z.object({
    authentication: z.literal(false),
    chat: z.boolean(),
  }),
});

export type ServerInfo = z.infer<typeof serverInfoSchema>;

export const apiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});
