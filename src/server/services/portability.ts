import { fileStore } from '../storage/file-store.js';
import { createHash, randomUUID } from 'node:crypto';
import { and, count, eq } from 'drizzle-orm';
import { ZodError } from 'zod';
import {
  expandedBackupSchema,
  MAX_EXPANDED_BACKUP_BYTES,
  compactValidatedBackup,
  expandValidatedBackup,
  importRequestSchema,
  importResultSchema,
  type Backup,
  type ImportResult,
} from '../../shared/backup.js';
import { MAX_ACCOUNT_CONVERSATIONS } from '../../shared/history.js';
import type { Conversation } from '../../shared/chat.js';
import type { openDatabase } from '../db/database.js';
import {
  backupImports,
  conversations,
  projects,
  documents,
  users,
} from '../db/schema.js';
import { DocumentService, validateRecord } from './documents.js';
import type { ImageSource } from '../../shared/images.js';
import type { DocumentContext } from '../../shared/documents.js';

export class PortabilityError extends Error {
  constructor(
    public readonly status: 400 | 409,
    message: string,
  ) {
    super(message);
  }
}
export class PortabilityService {
  constructor(private readonly db: ReturnType<typeof openDatabase>['db']) {}

  export(ownerId: string): Backup {
    return this.db.transaction(() => {
      // Fail before materializing a large account into JS. Iterate lengths so an
      // oversized account stops early without reading every remaining snapshot.
      let storedBytes = 0;
      for (const row of this.db.$client
        .prepare(
          'SELECT length(CAST(state AS BLOB)) AS bytes FROM conversations WHERE owner_id = ?',
        )
        .iterate(ownerId) as Iterable<{ bytes: number }>) {
        storedBytes += row.bytes;
        if (storedBytes > MAX_EXPANDED_BACKUP_BYTES)
          throw new PortabilityError(
            409,
            'Stored conversation data exceeds the 64 MB backup limit. No partial backup was exported.',
          );
      }
      const projectRows = this.db
        .select()
        .from(projects)
        .where(eq(projects.ownerId, ownerId))
        .all();
      const rows = this.db
        .select()
        .from(conversations)
        .where(eq(conversations.ownerId, ownerId))
        .all();
      let states: unknown[];
      try {
        states = rows.map((row) => JSON.parse(row.state) as unknown);
      } catch {
        throw new PortabilityError(
          409,
          'A conversation is damaged. Repair or restore it before exporting a backup.',
        );
      }
      const documentRecords = new DocumentService(this.db).records(ownerId);
      // Image originals remain portable when OCR finds no text. Import still
      // revalidates their bytes and schedules fresh extraction independently.
      if (
        documentRecords.some(
          (row) => row.status !== 'ready' && !/\.(png|jpe?g)$/i.test(row.name),
        )
      )
        throw new PortabilityError(
          409,
          'Finish processing documents, or retry or delete unsuccessful documents before exporting.',
        );
      const parsed = expandedBackupSchema.safeParse({
        format: 'betterchat.backup',
        version: 1,
        exportedAt: new Date().toISOString(),
        projects: projectRows.map(
          ({ id, name, instructions, model, revision, parameters }) => ({
            id,
            name,
            instructions,
            model,
            revision,
            parameters: JSON.parse(parameters) as unknown,
          }),
        ),
        conversations: states,
        documents: documentRecords,
      });
      if (!parsed.success)
        throw new PortabilityError(
          409,
          'The account exceeds backup limits or contains invalid records. No partial backup was exported.',
        );
      if (
        parsed.data.conversations.some(
          (conversation) => conversation.run?.status === 'running',
        )
      )
        throw new PortabilityError(
          409,
          'Stop or finish all responses before exporting a backup.',
        );
      try {
        return compactValidatedBackup(parsed.data);
      } catch (cause) {
        if (!(cause instanceof ZodError)) throw cause;
        throw new PortabilityError(
          409,
          'The account exceeds backup limits. No partial backup was exported.',
        );
      }
    });
  }

  import(ownerId: string, input: unknown): ImportResult {
    const parsed = importRequestSchema.safeParse(input);
    if (!parsed.success)
      throw new PortabilityError(
        400,
        'Invalid version-1 or version-2 backup: check size, IDs, project references, and field limits. No records were imported.',
      );
    const { requestId, backup: wireBackup } = parsed.data;
    const hash = createHash('sha256')
      .update(JSON.stringify(wireBackup))
      .digest('hex');
    const backup = expandValidatedBackup(wireBackup);
    if (
      (backup.documents ?? []).some(
        (record) => record.originalBase64 !== undefined,
      )
    ) {
      const actor = this.db
        .select()
        .from(users)
        .where(eq(users.id, ownerId))
        .get();
      if (!actor || actor.disabledAt !== null)
        throw new PortabilityError(
          409,
          'Enable the account before importing rich documents.',
        );
    }
    try {
      for (const record of backup.documents ?? []) validateRecord(record);
    } catch {
      throw new PortabilityError(
        400,
        'Invalid document content, format, byte count, or checksum. Nothing was imported.',
      );
    }
    const created: string[] = [];
    try {
      return this.db.transaction(() => {
        const receipt = this.db
          .select()
          .from(backupImports)
          .where(
            and(
              eq(backupImports.ownerId, ownerId),
              eq(backupImports.requestId, requestId),
            ),
          )
          .get();
        if (receipt) {
          if (receipt.hash !== hash)
            throw new PortabilityError(
              409,
              'Import request ID was already used for a different backup.',
            );
          return importResultSchema.parse(JSON.parse(receipt.result));
        }
        const priorImports = this.db
          .select({ value: count() })
          .from(backupImports)
          .where(eq(backupImports.ownerId, ownerId))
          .get()!.value;
        if (priorImports >= 100)
          throw new PortabilityError(
            409,
            'This account has reached its 100-import limit.',
          );
        const projectCount = this.db
          .select({ value: count() })
          .from(projects)
          .where(eq(projects.ownerId, ownerId))
          .get()!.value;
        const conversationCount = this.db
          .select({ value: count() })
          .from(conversations)
          .where(eq(conversations.ownerId, ownerId))
          .get()!.value;
        const documentCount = this.db
          .select({ value: count() })
          .from(documents)
          .where(eq(documents.ownerId, ownerId))
          .get()!.value;
        if (
          documentCount + (backup.documents?.length ?? 0) > 20 ||
          projectCount + backup.projects.length > 20 ||
          conversationCount + backup.conversations.length >
            MAX_ACCOUNT_CONVERSATIONS
        )
          throw new PortabilityError(
            409,
            `Import would exceed the account limit of 20 documents, 20 projects or ${MAX_ACCOUNT_CONVERSATIONS} chats. Nothing was imported.`,
          );
        const projectIds = new Map(
          backup.projects.map((project) => [project.id, randomUUID()]),
        );
        for (const project of backup.projects)
          this.db
            .insert(projects)
            .values({
              ...project,
              parameters: JSON.stringify(project.parameters ?? {}),
              id: projectIds.get(project.id)!,
              revision: 0,
              ownerId,
            })
            .run();
        const result: ImportResult = {
          projectIds: [...projectIds.values()],
          conversationIds: [],
        };
        const documentIds = new Map(
          (backup.documents ?? []).map((document) => [
            document.id,
            randomUUID(),
          ]),
        );
        if (documentIds.size) result.documentIds = [...documentIds.values()];
        for (const document of backup.documents ?? []) {
          const id = documentIds.get(document.id)!;
          const derivedSha256 = fileStore(this.db).create(
            id,
            document.originalBase64
              ? Buffer.from(document.originalBase64, 'base64')
              : Buffer.from(document.content),
            document.originalBase64 ? undefined : document.content,
          );
          created.push(id);
          this.db
            .insert(documents)
            .values({
              ...document,
              ...(document.originalBase64
                ? {
                    content: '',
                    status: 'queued' as const,
                    queuedAt: Date.now(),
                    error: null,
                  }
                : { status: 'ready' as const, error: null }),
              id,
              content: '',
              originalBase64: null,
              storageVersion: 1,
              derivedSha256,
              extractionVersion: derivedSha256 ? 1 : null,
              ownerId,
              projectId: document.projectId
                ? projectIds.get(document.projectId)!
                : null,
            })
            .run();
        }
        const remapDocuments = (context: DocumentContext): DocumentContext => ({
          ...context,
          sources: context.sources.map((source) => ({
            ...source,
            documentId: documentIds.get(source.documentId) ?? source.documentId,
          })),
        });
        const remapImages = (images: ImageSource[]) =>
          images.map((image) => ({
            ...image,
            documentId: documentIds.get(image.documentId) ?? image.documentId,
          }));
        for (const source of backup.conversations) {
          const messageIds = new Map(
            source.messages.map((message) => [message.id, randomUUID()]),
          );
          const remapCompaction = (
            compaction: NonNullable<Conversation['compaction']>,
          ) => ({
            ...compaction,
            fromMessageId: messageIds.get(compaction.fromMessageId)!,
          });
          const state: Conversation = {
            ...source,
            id: randomUUID(),
            revision: 0,
            // Imported provenance is inspectable, not permission to send pixels.
            ...(source.imageSources !== undefined
              ? { imageSources: null }
              : {}),
            ...(source.documentSources
              ? { documentSources: remapDocuments(source.documentSources) }
              : {}),
            ...(source.projectId
              ? { projectId: projectIds.get(source.projectId)! }
              : {}),
            messages: source.messages.map((message) => ({
              ...message,
              id: messageIds.get(message.id)!,
              ...(message.evidence
                ? {
                    evidence: {
                      ...message.evidence,
                      ...(message.evidence.documentSources
                        ? {
                            documentSources: remapDocuments(
                              message.evidence.documentSources,
                            ),
                          }
                        : {}),
                      ...(message.evidence.imageSources
                        ? {
                            imageSources: remapImages(
                              message.evidence.imageSources,
                            ),
                          }
                        : {}),
                    },
                  }
                : {}),
            })),
            ...(source.compaction
              ? { compaction: remapCompaction(source.compaction) }
              : {}),
            run: source.run
              ? {
                  ...source.run,
                  id: randomUUID(),
                  ...(source.run.context
                    ? {
                        context: {
                          ...source.run.context,
                          ...(source.run.context.imageSources
                            ? {
                                imageSources: remapImages(
                                  source.run.context.imageSources,
                                ),
                              }
                            : {}),
                          ...(source.run.context.documentSources
                            ? {
                                documentSources: remapDocuments(
                                  source.run.context.documentSources,
                                ),
                              }
                            : {}),
                          messageIds: source.run.context.messageIds.map((id) =>
                            messageIds.get(id)!,
                          ),
                          ...(source.run.context.compaction
                            ? {
                                compaction: remapCompaction(
                                  source.run.context.compaction,
                                ),
                              }
                            : {}),
                        },
                      }
                    : {}),
                  ...(source.run.status === 'running'
                    ? {
                        status: 'failed' as const,
                        error:
                          'This imported response was unfinished. Review the transcript before retrying.',
                      }
                    : {}),
                }
              : null,
          };
          const now = Date.now();
          this.db
            .insert(conversations)
            .values({
              id: state.id,
              ownerId,
              state: JSON.stringify(state),
              createdAt: now,
              updatedAt: now,
            })
            .run();
          result.conversationIds.push(state.id);
        }
        // Receipt and imported records commit together, so ambiguous responses can be retried safely.
        this.db
          .insert(backupImports)
          .values({ ownerId, requestId, hash, result: JSON.stringify(result) })
          .run();
        return result;
      });
    } catch (error) {
      for (const id of created) {
        try {
          fileStore(this.db).remove(id);
        } catch {
          /* Startup removes orphans. */
        }
      }
      throw error;
    }
  }
}
