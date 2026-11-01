import { z } from 'zod';
import {
  chatMessageSchema,
  chatRunSchema,
  conversationSchema,
} from './chat.js';
import { projectSchema } from './projects.js';
import { assembleContext } from './context.js';
import { documentRecordSchema } from './documents.js';

export const MAX_BACKUP_BYTES = 8_000_000;
const portableConversationSchema = conversationSchema
  .extend({
    messages: chatMessageSchema
      .extend({ text: z.string().max(32_000) })
      .strict()
      .array()
      .max(41),
    run: chatRunSchema
      .extend({
        error: z.string().max(1000).optional(),
        finishReason: z.string().max(200).optional(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export const backupSchema = z
  .object({
    format: z.literal('betterchat.backup'),
    version: z.literal(1),
    exportedAt: z.iso.datetime(),
    projects: projectSchema.strict().array().max(20),
    conversations: portableConversationSchema.array().max(20),
    documents: documentRecordSchema.array().max(20).optional(),
  })
  .strict()
  .superRefine((backup, context) => {
    const projects = new Set(backup.projects.map((project) => project.id));
    const conversations = new Set(
      backup.conversations.map((conversation) => conversation.id),
    );
    if (
      projects.size !== backup.projects.length ||
      conversations.size !== backup.conversations.length
    )
      context.addIssue({
        code: 'custom',
        message: 'Duplicate project or conversation IDs.',
      });
    if (
      new Set(backup.documents?.map((document) => document.id)).size !==
      (backup.documents?.length ?? 0)
    )
      context.addIssue({ code: 'custom', message: 'Duplicate document IDs.' });
    for (const document of backup.documents ?? [])
      if (document.projectId && !projects.has(document.projectId))
        context.addIssue({
          code: 'custom',
          message: 'Invalid document project reference.',
        });
    for (const conversation of backup.conversations) {
      if (
        conversation.messages.some(
          (message) =>
            message.role !== 'assistant' && message.reasoning !== undefined,
        )
      )
        context.addIssue({
          code: 'custom',
          message: 'Provider reasoning is assistant-only.',
        });
      if (
        conversation.messages.some(
          (message) =>
            message.role !== 'assistant' && message.evidence !== undefined,
        )
      )
        context.addIssue({
          code: 'custom',
          message: 'Source evidence is assistant-only.',
        });
      const ids = new Set(conversation.messages.map((message) => message.id));
      if (
        conversation.run?.context?.messageIds.some((id) => !ids.has(id)) ||
        (conversation.run?.context?.compaction &&
          !ids.has(conversation.run.context.compaction.fromMessageId))
      )
        context.addIssue({
          code: 'custom',
          message: 'Invalid recorded context reference.',
        });
      try {
        assembleContext(conversation, { instructions: '', model: '' });
      } catch {
        context.addIssue({
          code: 'custom',
          message: 'Invalid compaction boundary.',
        });
      }
      if (conversation.projectId && !projects.has(conversation.projectId))
        context.addIssue({
          code: 'custom',
          message:
            'A conversation references a project missing from the backup.',
        });
      if (
        new Set(conversation.messages.map((message) => message.id)).size !==
        conversation.messages.length
      )
        context.addIssue({ code: 'custom', message: 'Duplicate message IDs.' });
    }
    if (
      new TextEncoder().encode(JSON.stringify(backup)).byteLength >
      MAX_BACKUP_BYTES
    )
      context.addIssue({
        code: 'custom',
        message: 'Backup exceeds the 8 MB limit.',
      });
  });
export const importRequestSchema = z
  .object({ requestId: z.uuid(), backup: backupSchema })
  .strict();
export const importResultSchema = z
  .object({
    projectIds: z.uuid().array().max(20),
    conversationIds: z.uuid().array().max(20),
    documentIds: z.uuid().array().max(20).optional(),
  })
  .strict();
export type Backup = z.infer<typeof backupSchema>;
export type ImportRequest = z.infer<typeof importRequestSchema>;
export type ImportResult = z.infer<typeof importResultSchema>;
