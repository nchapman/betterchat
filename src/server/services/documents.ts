import { validateImageSignature } from './document-ocr.js';
import { fileStore, StorageUnavailableError } from '../storage/file-store.js';
import { collectGarbage } from '../storage/lifecycle.js';
import { createHash, randomUUID } from 'node:crypto';
import { and, count, eq, sql } from 'drizzle-orm';
import { extractDocument } from './document-extractor.js';
import { documents, documentGarbage, projects, users } from '../db/schema.js';
import type { openDatabase } from '../db/database.js';
import { ChatError } from '../spike/conversations.js';
import {
  documentRecordSchema,
  documentSchema,
  documentNameSchema,
  MAX_DOCUMENT_BYTES,
  MAX_TEXT_DOCUMENT_BYTES,
  TEXT_EXTENSIONS,
  isRichDocument,
  type DocumentRecord,
  type DocumentQuery,
  type DocumentContext,
} from '../../shared/documents.js';

export function validateDocument(name: string, bytes: Uint8Array) {
  if (
    !documentNameSchema.safeParse(name).success ||
    !TEXT_EXTENSIONS.includes(name.split('.').at(-1)?.toLowerCase() ?? '')
  )
    throw new ChatError(
      400,
      'Choose a supported UTF-8 text, Markdown, CSV, or source-code file. Use PDF, DOCX, XLSX, PNG or JPEG for rich documents.',
    );
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_TEXT_DOCUMENT_BYTES)
    throw new ChatError(400, 'Files must contain 1–128,000 bytes.');
  let content: string;
  try {
    content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    throw new ChatError(
      400,
      'The file must be valid UTF-8 text, not binary data.',
    );
  }
  if (
    !content.trim() ||
    [...content].some((char) => {
      const code = char.codePointAt(0)!;
      return code < 32 && ![9, 10, 13].includes(code);
    })
  )
    throw new ChatError(
      400,
      'Empty or binary/control-character content is unsupported.',
    );
  return {
    content,
    bytes: bytes.byteLength,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}
function validateBinary(name: string, bytes: Uint8Array) {
  if (
    !documentNameSchema.safeParse(name).success ||
    !isRichDocument(name) ||
    !bytes.length ||
    bytes.length > MAX_DOCUMENT_BYTES
  )
    throw new ChatError(
      400,
      'Choose a supported file of at most 2,000,000 bytes.',
    );
  const format = name.split('.').at(-1)!.toLowerCase();
  if (['png', 'jpg', 'jpeg'].includes(format)) {
    try {
      validateImageSignature(bytes, format);
    } catch (error) {
      throw new ChatError(
        400,
        error instanceof Error ? error.message : 'Invalid image.',
      );
    }
  }
  const head = Buffer.from(bytes.subarray(0, 5));
  if (
    !['png', 'jpg', 'jpeg'].includes(format) &&
    (name.toLowerCase().endsWith('.pdf')
      ? head.toString() !== '%PDF-'
      : !head.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4])))
  )
    throw new ChatError(400, 'File signature does not match its extension.');
  return {
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}
export function validateRecord(record: DocumentRecord) {
  let actual;
  if (isRichDocument(record.name)) {
    if (!record.originalBase64)
      throw new ChatError(400, 'Missing original document.');
    const bytes = Buffer.from(record.originalBase64, 'base64');
    if (bytes.toString('base64') !== record.originalBase64)
      throw new ChatError(400, 'Invalid base64.');
    actual = validateBinary(record.name, bytes);
  } else {
    if (record.originalBase64 !== undefined)
      throw new ChatError(400, 'Text originals must be stored as text.');
    actual = validateDocument(
      record.name,
      new TextEncoder().encode(record.content),
    );
  }
  if (actual.bytes !== record.bytes || actual.sha256 !== record.sha256)
    throw new ChatError(
      400,
      'Document bytes or checksum do not match the backup.',
    );
}
function normalized<T extends { error: string | null }>(row: T) {
  return { ...row, error: row.error ?? undefined };
}
function chunks(record: DocumentRecord): DocumentContext['sources'] {
  const output: DocumentContext['sources'] = [];
  let text = '',
    startLine = 1,
    endLine = 1;
  const flush = () => {
    if (text.trim())
      output.push({
        documentId: record.id,
        name: record.name,
        sha256: record.sha256,
        startLine,
        endLine,
        text,
      });
    text = '';
  };
  const lines = record.content.split('\n');
  for (const [index, line] of lines.entries()) {
    // Bound every excerpt, including a single very long line, without splitting Unicode pairs.
    for (const char of line + (index < lines.length - 1 ? '\n' : '')) {
      if (text.length + char.length > 1800) flush();
      if (!text) startLine = index + 1;
      endLine = index + 1;
      text += char;
    }
  }
  flush();
  return output;
}
const metadata = {
  id: documents.id,
  name: documents.name,
  bytes: documents.bytes,
  sha256: documents.sha256,
  projectId: documents.projectId,
  createdAt: documents.createdAt,
  status: documents.status,
  error: documents.error,
};
export class DocumentService {
  private started = false;
  private closed = false;
  private active: { id: string; controller: AbortController } | undefined;
  private running: Promise<void> | undefined;
  private wakeRequested = false;
  constructor(
    private readonly db: ReturnType<typeof openDatabase>['db'],
    private readonly extractor = extractDocument,
  ) {}
  private enabled(ownerId: string) {
    const user = this.db
      .select()
      .from(users)
      .where(eq(users.id, ownerId))
      .get();
    if (!user || user.disabledAt !== null)
      throw new ChatError(409, 'Account is disabled.');
  }
  start() {
    if (this.started || this.closed) return;
    this.db
      .update(documents)
      .set({
        status: 'interrupted',
        error: 'Processing was interrupted. Retry this document.',
      })
      .where(eq(documents.status, 'processing'))
      .run();
    this.started = true;
    this.wake();
  }
  wake() {
    if (!this.started || this.closed) return;
    if (this.running) {
      this.wakeRequested = true;
      return;
    }
    this.wakeRequested = false;
    let failed = false;
    // Storage faults pause this run; only a later explicit wake retries.
    this.running = this.work()
      .catch((error: unknown) => {
        failed = true;
        this.active?.controller.abort();
        if (!this.closed && this.active) {
          try {
            this.db
              .update(documents)
              .set({
                status: 'interrupted',
                error: 'Processing was interrupted. Retry this document.',
              })
              .where(
                and(
                  eq(documents.id, this.active.id),
                  eq(documents.status, 'processing'),
                ),
              )
              .run();
          } catch {
            /* Storage may still be unavailable. Startup recovers processing rows. */
          }
        }
        this.active = undefined;
        if (!(error instanceof StorageUnavailableError))
          console.error(
            'Document queue storage failure; paused until next wake.',
          );
      })
      .finally(() => {
        this.running = undefined;
        if (!failed && this.wakeRequested) this.wake();
      });
  }

  async drain() {
    while (this.running) await this.running;
  }
  private async work() {
    while (!this.closed) {
      const row = this.db
        .select()
        .from(documents)
        .where(eq(documents.status, 'queued'))
        .orderBy(documents.queuedAt, sql`rowid`)
        .get();
      if (!row) return;
      try {
        this.enabled(row.ownerId);
      } catch (error) {
        if (!(error instanceof ChatError)) throw error;
        this.db
          .update(documents)
          .set({
            status: 'interrupted',
            error: 'Account disabled. Retry after enabling the account.',
          })
          .where(eq(documents.id, row.id))
          .run();
        continue;
      }
      const controller = new AbortController();
      this.active = { id: row.id, controller };
      this.db
        .update(documents)
        .set({ status: 'processing', error: null })
        .where(eq(documents.id, row.id))
        .run();
      let outcome:
        | {
            content: string;
            derivedSha256: string;
            extractionVersion: number;
            status: 'ready';
            error: null;
          }
        | { status: 'failed'; error: string };
      try {
        const result = await this.extractor(
          row.name,
          fileStore(this.db).original(row),
          controller.signal,
        );
        const content = validateDocument(
          'extracted.txt',
          new TextEncoder().encode(result.content),
        ).content;
        if (this.closed || controller.signal.aborted) {
          this.active = undefined;
          continue;
        }
        outcome = {
          content: '',
          derivedSha256: fileStore(this.db).putDerived(row.id, content),
          extractionVersion: 1,
          status: 'ready',
          error: null,
        };
      } catch (error) {
        if (error instanceof StorageUnavailableError) throw error;
        outcome = {
          status: 'failed',
          error:
            error instanceof Error
              ? error.message.slice(0, 1000)
              : 'Extraction failed.',
        };
      }
      if (!this.closed && !controller.signal.aborted)
        this.db
          .update(documents)
          .set(outcome)
          .where(
            and(eq(documents.id, row.id), eq(documents.status, 'processing')),
          )
          .run();
      this.active = undefined;
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.active?.controller.abort();
    this.db
      .update(documents)
      .set({
        status: 'interrupted',
        error: 'Processing stopped. Retry this document.',
      })
      .where(eq(documents.status, 'processing'))
      .run();
  }
  original(ownerId: string, id: string): Uint8Array {
    return fileStore(this.db).original(this.row(ownerId, id));
  }
  retry(ownerId: string, id: string) {
    const row = this.row(ownerId, id);
    this.enabled(ownerId);
    if (
      this.closed ||
      !['failed', 'cancelled', 'interrupted'].includes(row.status) ||
      !isRichDocument(row.name)
    )
      throw new ChatError(
        409,
        'Only failed, cancelled or interrupted rich documents can be retried.',
      );
    fileStore(this.db).original(row);
    this.db
      .update(documents)
      .set({ status: 'queued', queuedAt: Date.now(), content: '', error: null })
      .where(eq(documents.id, id))
      .run();
    const result = this.list(ownerId).find((row) => row.id === id)!;
    this.wake();
    return result;
  }
  cancel(ownerId: string, id: string) {
    const row = this.row(ownerId, id);
    if (!['queued', 'processing'].includes(row.status))
      throw new ChatError(
        409,
        'Only queued or processing documents can be cancelled.',
      );
    this.db
      .update(documents)
      .set({ status: 'cancelled', error: 'Cancelled.' })
      .where(eq(documents.id, id))
      .run();
    if (this.active?.id === id) this.active.controller.abort();
    return this.list(ownerId).find((row) => row.id === id)!;
  }
  list(ownerId: string) {
    return this.db
      .select(metadata)
      .from(documents)
      .where(eq(documents.ownerId, ownerId))
      .all()
      .map((row) => documentSchema.parse(normalized(row)));
  }
  private row(ownerId: string, id: string) {
    const row = this.db
      .select()
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.ownerId, ownerId)))
      .get();
    if (!row) throw new ChatError(404, 'Document not found.');
    return row;
  }
  private record(row: typeof documents.$inferSelect) {
    const store = fileStore(this.db);
    const original = store.original(row);
    return documentRecordSchema.parse({
      ...documentSchema.strip().parse(normalized(row)),
      content: row.status === 'ready' ? store.derived(row) : '',
      originalBase64: isRichDocument(row.name)
        ? original.toString('base64')
        : undefined,
    });
  }
  records(ownerId: string) {
    return this.db
      .select()
      .from(documents)
      .where(eq(documents.ownerId, ownerId))
      .all()
      .map((row) => this.record(row));
  }
  get(ownerId: string, id: string) {
    return this.record(this.row(ownerId, id));
  }
  upload(
    ownerId: string,
    name: string,
    bytes: Uint8Array,
    projectId: string | null,
  ) {
    this.enabled(ownerId);
    if (this.closed) throw new ChatError(409, 'Document service is closed.');
    const extracted = isRichDocument(name)
      ? {
          ...validateBinary(name, bytes),
          content: '',
          originalBase64: Buffer.from(bytes).toString('base64'),
          status: 'queued' as const,
          queuedAt: Date.now(),
        }
      : { ...validateDocument(name, bytes), status: 'ready' as const };
    const created: string[] = [];
    let result;
    try {
      result = this.db.transaction(() => {
        if (
          projectId !== null &&
          !this.db
            .select({ id: projects.id })
            .from(projects)
            .where(
              and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)),
            )
            .get()
        )
          throw new ChatError(404, 'Project not found.');
        const duplicate = this.list(ownerId).find(
          (row) =>
            row.name === name &&
            row.projectId === projectId &&
            row.sha256 === extracted.sha256,
        );
        if (duplicate) return documentSchema.strip().parse(duplicate);
        if (
          this.db
            .select({ value: count() })
            .from(documents)
            .where(eq(documents.ownerId, ownerId))
            .get()!.value >= 20
        )
          throw new ChatError(
            409,
            'This account has reached its 20-document limit.',
          );
        const record = {
          id: randomUUID(),
          name,
          ...extracted,
          projectId,
          createdAt: new Date().toISOString(),
        };
        const derivedSha256 = fileStore(this.db).create(
          record.id,
          bytes,
          record.status === 'ready' ? record.content : undefined,
        );
        created.push(record.id);
        this.db
          .insert(documents)
          .values({
            ...record,
            ownerId,
            content: '',
            originalBase64: null,
            storageVersion: 1,
            derivedSha256,
            extractionVersion: derivedSha256 ? 1 : null,
          })
          .run();
        return documentSchema.strip().parse(record);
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
    this.wake();
    return result;
  }
  retrieve(ownerId: string, input: DocumentQuery): DocumentContext {
    const candidates = input.documentIds.flatMap((id) => {
      const row = this.get(ownerId, id);
      if (row.status !== 'ready')
        throw new ChatError(
          409,
          'Document is not ready. Retry or wait for processing.',
        );
      return chunks(row);
    });
    const terms = [
      ...new Set(input.query.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []),
    ];
    const ranked = candidates
      .map((source, index) => {
        const lower = source.text.toLowerCase();
        return {
          source,
          index,
          score: terms.reduce(
            (score, term) => score + (lower.includes(term) ? 1 : 0),
            0,
          ),
        };
      })
      .filter((item) => !terms.length || item.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index);
    return {
      query: input.query,
      sources: ranked.slice(0, 8).map((item) => item.source),
      limited: ranked.length < candidates.length || ranked.length > 8,
    };
  }
  delete(ownerId: string, id: string) {
    this.row(ownerId, id);
    if (this.active?.id === id) this.active.controller.abort();
    this.db.transaction(() => {
      this.db.insert(documentGarbage).values({ id }).run();
      this.db
        .delete(documents)
        .where(and(eq(documents.id, id), eq(documents.ownerId, ownerId)))
        .run();
    });
    collectGarbage(this.db, fileStore(this.db));
  }
}
