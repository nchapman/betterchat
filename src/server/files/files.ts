import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { FileInfo } from '../../shared/api.js';
import type { Db } from '../db/index.js';
import { fileChunks, files, type FileRow } from '../db/schema.js';
import { notFound } from '../http.js';
import { detectMediaType, extractText } from './extract.js';

const CHUNK_LENGTH = 1500;

export function toFileInfo(row: FileRow): FileInfo {
  return {
    id: row.id,
    name: row.name,
    mediaType: row.mediaType,
    size: row.size,
    hasText: row.text !== null,
    projectId: row.projectId,
    createdAt: row.createdAt.getTime(),
  };
}

export interface Passage {
  fileId: string;
  fileName: string;
  text: string;
}

/** Uploaded files: originals on disk, extracted text and passages in SQLite. */
export class FileService {
  private readonly directory: string;

  constructor(
    private readonly db: Db,
    dataDir: string,
  ) {
    this.directory = join(dataDir, 'files');
    mkdirSync(this.directory, { recursive: true });
  }

  async upload(
    userId: string,
    file: { name: string; type: string; bytes: Buffer },
    projectId: string | null,
  ) {
    const mediaType = detectMediaType(file.name, file.type);
    const text = await extractText(mediaType, file.bytes);
    const id = randomUUID();
    await writeFile(this.path(id), file.bytes);
    const row = this.db.transaction((tx) => {
      const row = tx
        .insert(files)
        .values({
          id,
          userId,
          projectId,
          name: file.name,
          mediaType,
          size: file.bytes.length,
          text,
        })
        .returning()
        .get();
      if (text)
        splitIntoChunks(text).forEach((chunk, position) =>
          tx
            .insert(fileChunks)
            .values({ fileId: id, position, text: chunk })
            .run(),
        );
      return row;
    });
    return toFileInfo(row);
  }

  get(userId: string, id: string): FileRow {
    const row = this.db
      .select()
      .from(files)
      .where(and(eq(files.id, id), eq(files.userId, userId)))
      .get();
    if (!row) throw notFound('File not found.');
    return row;
  }

  /** Files owned by the user, looked up together (missing ids are skipped). */
  getMany(userId: string, ids: string[]): FileRow[] {
    if (!ids.length) return [];
    return this.db
      .select()
      .from(files)
      .where(and(inArray(files.id, ids), eq(files.userId, userId)))
      .all();
  }

  read(row: FileRow) {
    return readFile(this.path(row.id));
  }

  listProjectFiles(userId: string, projectId: string) {
    return this.db
      .select()
      .from(files)
      .where(and(eq(files.userId, userId), eq(files.projectId, projectId)))
      .orderBy(files.name)
      .all();
  }

  async delete(userId: string, id: string) {
    this.get(userId, id);
    await this.remove([id]);
  }

  async deleteProjectFiles(userId: string, projectId: string) {
    await this.remove(
      this.listProjectFiles(userId, projectId).map((row) => row.id),
    );
  }

  async deleteUserFiles(userId: string) {
    const rows = this.db
      .select({ id: files.id })
      .from(files)
      .where(eq(files.userId, userId))
      .all();
    await this.remove(rows.map((row) => row.id));
  }

  /** Finds the passages of the given files that best match the query. */
  searchPassages(fileIds: string[], query: string, limit: number): Passage[] {
    const match = toMatchQuery(query);
    if (!fileIds.length || !match) return [];
    return this.db
      .select({
        fileId: fileChunks.fileId,
        fileName: files.name,
        text: fileChunks.text,
      })
      .from(fileChunks)
      .innerJoin(files, eq(files.id, fileChunks.fileId))
      .innerJoin(
        sql`file_chunks_fts`,
        sql`file_chunks_fts.rowid = ${fileChunks.id}`,
      )
      .where(
        and(
          inArray(fileChunks.fileId, fileIds),
          sql`file_chunks_fts MATCH ${match}`,
        ),
      )
      .orderBy(sql`bm25(file_chunks_fts)`)
      .limit(limit)
      .all();
  }

  private async remove(ids: string[]) {
    if (!ids.length) return;
    this.db.delete(files).where(inArray(files.id, ids)).run();
    await Promise.all(ids.map((id) => rm(this.path(id), { force: true })));
  }

  private path(id: string) {
    return join(this.directory, id);
  }
}

/** Splits text into passages of roughly CHUNK_LENGTH at paragraph breaks. */
export function splitIntoChunks(text: string): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const paragraph of text.split(/\n\s*\n/)) {
    for (let start = 0; start < paragraph.length; start += CHUNK_LENGTH) {
      const piece = paragraph.slice(start, start + CHUNK_LENGTH);
      if (current && current.length + piece.length > CHUNK_LENGTH) {
        chunks.push(current);
        current = '';
      }
      current = current ? `${current}\n\n${piece}` : piece;
    }
  }
  if (current.trim()) chunks.push(current);
  return chunks;
}

/** Turns free text into an FTS5 query matching any of its words. */
export function toMatchQuery(text: string) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  return [...new Set(words)]
    .slice(0, 32)
    .map((word) => `"${word}"`)
    .join(' OR ');
}
