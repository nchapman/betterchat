import { createHash, randomUUID } from 'node:crypto';
import { and, count, eq } from 'drizzle-orm';
import { documents, projects } from '../db/schema.js';
import type { openDatabase } from '../db/database.js';
import { ChatError } from '../spike/conversations.js';
import {
  documentRecordSchema,
  documentSchema,
  documentNameSchema,
  MAX_DOCUMENT_BYTES,
  TEXT_EXTENSIONS,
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
      'Choose a supported UTF-8 text, Markdown, CSV, or source-code file. PDF, Office, and images are not supported yet.',
    );
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_DOCUMENT_BYTES)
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
export function validateRecord(record: DocumentRecord) {
  const actual = validateDocument(
    record.name,
    new TextEncoder().encode(record.content),
  );
  if (actual.bytes !== record.bytes || actual.sha256 !== record.sha256)
    throw new ChatError(
      400,
      'Document bytes or checksum do not match the backup.',
    );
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
};
export class DocumentService {
  constructor(private readonly db: ReturnType<typeof openDatabase>['db']) {}
  list(ownerId: string) {
    return this.db
      .select(metadata)
      .from(documents)
      .where(eq(documents.ownerId, ownerId))
      .all()
      .map((row) => documentSchema.parse(row));
  }
  records(ownerId: string) {
    return this.db
      .select({ ...metadata, content: documents.content })
      .from(documents)
      .where(eq(documents.ownerId, ownerId))
      .all()
      .map((row) => documentRecordSchema.parse(row));
  }
  get(ownerId: string, id: string) {
    const row = this.db
      .select({ ...metadata, content: documents.content })
      .from(documents)
      .where(and(eq(documents.id, id), eq(documents.ownerId, ownerId)))
      .get();
    if (!row) throw new ChatError(404, 'Document not found.');
    return documentRecordSchema.parse(row);
  }
  upload(
    ownerId: string,
    name: string,
    bytes: Uint8Array,
    projectId: string | null,
  ) {
    const extracted = validateDocument(name, bytes);
    return this.db.transaction(() => {
      if (
        projectId !== null &&
        !this.db
          .select({ id: projects.id })
          .from(projects)
          .where(and(eq(projects.id, projectId), eq(projects.ownerId, ownerId)))
          .get()
      )
        throw new ChatError(404, 'Project not found.');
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
      this.db
        .insert(documents)
        .values({ ...record, ownerId })
        .run();
      return documentSchema.strip().parse(record);
    });
  }
  retrieve(ownerId: string, input: DocumentQuery): DocumentContext {
    const candidates = input.documentIds.flatMap((id) =>
      chunks(this.get(ownerId, id)),
    );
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
    this.get(ownerId, id);
    this.db
      .delete(documents)
      .where(and(eq(documents.id, id), eq(documents.ownerId, ownerId)))
      .run();
  }
}
