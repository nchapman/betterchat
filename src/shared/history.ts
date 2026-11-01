import { z } from 'zod';
import type { Conversation } from './chat.js';

export const historyUpdateSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    title: z.string().trim().min(1).max(120).optional(),
    pinned: z.boolean().optional(),
    archived: z.boolean().optional(),
    projectId: z.uuid().nullable().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.title !== undefined ||
      value.pinned !== undefined ||
      value.archived !== undefined ||
      value.projectId !== undefined,
    'Provide a history change.',
  );
export type HistoryUpdate = z.infer<typeof historyUpdateSchema>;
export const historySearchResultSchema = z.object({
  conversationId: z.uuid(),
  messageId: z.uuid().nullable(),
  title: z.string(),
  excerpt: z.string(),
  archived: z.boolean(),
});
export type HistorySearchResult = z.infer<typeof historySearchResultSchema>;
export function conversationTitle(conversation: Conversation) {
  return (
    conversation.title ??
    conversation.messages
      .find((message) => message.role === 'user')
      ?.text.replace(/\s+/g, ' ')
      .slice(0, 120) ??
    'New conversation'
  );
}

export function exportConversation(
  conversation: Conversation,
  format: 'json' | 'markdown' | 'text',
) {
  if (format === 'json')
    return JSON.stringify(
      { format: 'betterchat.conversation', version: 1, conversation },
      null,
      2,
    );
  const escape = (text: string) =>
    format === 'text' ? text : text.replace(/[\\`*_{}[\]()#+.!<>|~-]/g, '\\$&');
  return (
    `# ${escape(conversationTitle(conversation))}\n\n` +
    conversation.messages
      .map(
        (message) =>
          `## ${message.role === 'user' ? 'You' : 'Assistant'}${message.outdated ? ' (previous answer, excluded from context)' : ''}\n\n${message.reasoning !== undefined ? `### Provider reasoning\n\n${escape(message.reasoning)}\n\n### Answer\n\n` : ''}${escape(message.text)}\n${
            message.evidence
              ? '\n### Copied source evidence (for this answer only)\n\n' +
                [
                  ...(message.evidence.imageSources?.map((source, index) => ({
                    anchor: `#source-image-${index + 1}`,
                    source,
                  })) ?? []),
                  ...(message.evidence.documentSources?.sources.map(
                    (source, index) => ({
                      anchor: `#source-document-${index + 1}`,
                      source,
                    }),
                  ) ?? []),
                  ...(message.evidence.webSources?.sources.map(
                    (source, index) => ({
                      anchor: `#source-web-${index + 1}`,
                      source,
                    }),
                  ) ?? []),
                  ...(message.evidence.mcpContext
                    ? [
                        {
                          anchor: '#source-mcp-1',
                          source: message.evidence.mcpContext,
                        },
                      ]
                    : []),
                ]
                  .map(
                    ({ anchor, source }) =>
                      `${escape(anchor)}\n\n${escape(JSON.stringify(source, null, 2))}\n`,
                  )
                  .join('\n')
              : ''
          }`,
      )
      .join('\n') +
    (conversation.run?.reasoning !== undefined
      ? `\n## Provider reasoning (${conversation.run.status}, pending answer)\n\n${escape(conversation.run.reasoning)}\n`
      : '')
  );
}

export const MAX_ACCOUNT_CONVERSATIONS = 1000;
export const historySummarySchema = z.object({
  id: z.uuid(),
  revision: z.number().int().nonnegative(),
  title: z.string().max(120),
  pinned: z.boolean(),
  archived: z.boolean(),
  projectId: z.uuid().nullable(),
  runStatus: z.enum(['running', 'completed', 'failed', 'cancelled']).nullable(),
  updatedAt: z.number().int().nonnegative(),
});
export type HistorySummary = z.infer<typeof historySummarySchema>;
export const historyPageSchema = z.object({
  latestId: z.uuid().nullable().optional(),
  items: z.array(historySummarySchema).max(50),
  nextCursor: z.string().nullable(),
});
export type HistoryPage = z.infer<typeof historyPageSchema>;
export const historyQuerySchema = z
  .object({
    archived: z.enum(['true', 'false']).default('false'),
    projectId: z.union([z.uuid(), z.literal('unassigned')]).optional(),
    cursor: z
      .string()
      .min(1)
      .max(1024)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional(),
  })
  .strict();
export type HistoryQuery = z.infer<typeof historyQuerySchema>;
