import { z } from 'zod';
import { MAX_ACCOUNT_CONVERSATIONS } from './history.js';
import { messageEvidenceSchema } from './evidence.js';
import {
  chatMessageSchema,
  chatRunSchema,
  conversationSchema,
} from './chat.js';
import { projectSchema } from './projects.js';
import { assembleContext } from './context.js';
import { documentRecordSchema } from './documents.js';

export const MAX_BACKUP_BYTES = 8_000_000;
export const MAX_EXPANDED_BACKUP_BYTES = 64_000_000;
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
export const expandedBackupSchema = z
  .object({
    format: z.literal('betterchat.backup'),
    version: z.literal(1),
    exportedAt: z.iso.datetime(),
    projects: projectSchema.strict().array().max(20),
    conversations: portableConversationSchema
      .array()
      .max(MAX_ACCOUNT_CONVERSATIONS),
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
      MAX_EXPANDED_BACKUP_BYTES
    )
      context.addIssue({
        code: 'custom',
        message: 'Expanded backup exceeds the 64 MB limit.',
      });
  });
export type ExpandedBackup = z.infer<typeof expandedBackupSchema>;
const byteLength = (value: unknown) =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;
const v1Schema = expandedBackupSchema.superRefine((backup, context) => {
  if (byteLength(backup) > MAX_BACKUP_BYTES)
    context.addIssue({
      code: 'custom',
      message: 'Backup exceeds the 8 MB limit.',
    });
});
const v2Schema = z
  .object({
    format: z.literal('betterchat.backup'),
    version: z.literal(2),
    exportedAt: z.iso.datetime(),
    projects: projectSchema.strict().array().max(20),
    conversations: portableConversationSchema
      .extend({
        messages: chatMessageSchema
          .omit({ evidence: true })
          .extend({
            text: z.string().max(32_000),
            evidenceRef: z.number().int().min(0).optional(),
          })
          .strict()
          .array()
          .max(41),
      })
      .strict()
      .array()
      .max(MAX_ACCOUNT_CONVERSATIONS),
    documents: documentRecordSchema.array().max(20).optional(),
    evidence: messageEvidenceSchema.array().max(MAX_ACCOUNT_CONVERSATIONS * 41),
  })
  .strict()
  .superRefine((backup, context) => {
    const used = new Set<number>();
    // Serialize each table entry only once. Never construct expanded evidence text
    // until the multiplicity-weighted UTF-8 budget has been checked.
    const { evidence, ...rest } = backup;
    const lengths = evidence.map(byteLength);
    const skeleton = {
      ...rest,
      version: 1 as const,
      conversations: backup.conversations.map((conversation) => ({
        ...conversation,
        messages: conversation.messages.map(({ evidenceRef, ...message }) => {
          if (evidenceRef !== undefined) {
            if (message.role !== 'assistant' || evidenceRef >= lengths.length)
              context.addIssue({
                code: 'custom',
                message: 'Invalid evidence reference.',
              });
            used.add(evidenceRef);
          }
          return message;
        }),
      })),
    };
    let expandedBytes = byteLength(skeleton);
    for (const conversation of backup.conversations)
      for (const message of conversation.messages)
        if (message.evidenceRef !== undefined)
          expandedBytes += (lengths[message.evidenceRef] ?? 0) + 12; // ,"evidence":
    if (expandedBytes > MAX_EXPANDED_BACKUP_BYTES)
      context.addIssue({
        code: 'custom',
        message: 'Expanded backup exceeds the 64 MB limit.',
      });
    if (used.size !== backup.evidence.length)
      context.addIssue({
        code: 'custom',
        message: 'Unused evidence table records.',
      });
    const checked = expandedBackupSchema.safeParse(skeleton);
    if (!checked.success)
      for (const issue of checked.error.issues)
        context.addIssue({
          code: 'custom',
          message: issue.message,
          path: issue.path,
        });
    if (byteLength(backup) > MAX_BACKUP_BYTES)
      context.addIssue({
        code: 'custom',
        message: 'Backup exceeds the 8 MB limit.',
      });
  });
export const backupSchema = z.discriminatedUnion('version', [
  v1Schema,
  v2Schema,
]);
export type BackupV2 = z.infer<typeof v2Schema>;

export function compactBackup(expanded: ExpandedBackup): BackupV2 {
  return compactValidatedBackup(expandedBackupSchema.parse(expanded));
}

/** Internal fast path: the caller must have validated with expandedBackupSchema. */
export function compactValidatedBackup(validated: ExpandedBackup): BackupV2 {
  const evidence: BackupV2['evidence'] = [];
  const indices = new Map<string, number>();
  const conversations = validated.conversations.map((conversation) => ({
    ...conversation,
    messages: conversation.messages.map(({ evidence: record, ...message }) => {
      if (record === undefined) return message;
      const key = JSON.stringify(record);
      let evidenceRef = indices.get(key);
      if (evidenceRef === undefined) {
        evidenceRef = evidence.length;
        indices.set(key, evidenceRef);
        evidence.push(record);
      }
      return { ...message, evidenceRef };
    }),
  }));
  return v2Schema.parse({ ...validated, version: 2, conversations, evidence });
}

export function expandBackup(input: Backup): ExpandedBackup {
  return expandValidatedBackup(backupSchema.parse(input));
}

/** Internal fast path: the caller must have validated wire and expansion bounds. */
export function expandValidatedBackup(backup: Backup): ExpandedBackup {
  if (backup.version === 1) return backup;
  const { evidence, ...rest } = backup;
  return {
    ...rest,
    version: 1,
    conversations: backup.conversations.map((conversation) => ({
      ...conversation,
      messages: conversation.messages.map(({ evidenceRef, ...message }) => ({
        ...message,
        ...(evidenceRef === undefined
          ? {}
          : { evidence: evidence[evidenceRef]! }),
      })),
    })),
  };
}
export const importRequestSchema = z
  .object({ requestId: z.uuid(), backup: backupSchema })
  .strict();
export const importResultSchema = z
  .object({
    projectIds: z.uuid().array().max(20),
    conversationIds: z.uuid().array().max(MAX_ACCOUNT_CONVERSATIONS),
    documentIds: z.uuid().array().max(20).optional(),
  })
  .strict();
export type Backup = z.infer<typeof backupSchema>;
export type ImportRequest = z.infer<typeof importRequestSchema>;
export type ImportResult = z.infer<typeof importResultSchema>;
