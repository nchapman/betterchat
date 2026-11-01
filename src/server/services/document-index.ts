import { createHash } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import type { openDatabase } from '../db/database.js';
import type {
  DocumentRecord,
  DocumentContext,
} from '../../shared/documents.js';
type DB = ReturnType<typeof openDatabase>['db'];
const VERSION = 1;

// Only quoted unicode61-compatible words; never accept FTS operators from callers.
export function documentMatch(query: string) {
  return [
    ...new Set(
      query
        .slice(0, 200)
        .toLowerCase()
        .match(/[\p{L}\p{N}\p{M}]+/gu) ?? [],
    ),
  ]
    .filter((term) => /[\p{L}\p{N}]/u.test(term))
    .slice(0, 32)
    .map((term) => `"${term}"*`)
    .join(' OR ');
}
function chunks(record: DocumentRecord): DocumentContext['sources'] {
  const output: DocumentContext['sources'] = [];
  let startLine = 1;
  for (let offset = 0; offset < record.content.length;) {
    let end = Math.min(offset + 1800, record.content.length);
    // Slice bounded windows rather than allocating one string per code point.
    // A newline belongs to the line it terminates, including at a chunk boundary.
    const last = record.content.charCodeAt(end - 1);
    if (end < record.content.length && last >= 0xd800 && last <= 0xdbff) end--;
    const text = record.content.slice(offset, end);
    const newlines = text.match(/\n/g)?.length ?? 0;
    if (text.trim())
      output.push({
        documentId: record.id,
        name: record.name,
        sha256: record.sha256,
        startLine,
        endLine: startLine + newlines - (text.endsWith('\n') ? 1 : 0),
        text,
      });
    startLine += newlines;
    offset = end;
  }
  return output;
}

function reconcile(db: DB, record: DocumentRecord) {
  // get() has verified both original and derived filesystem checksums. Keep those
  // reads on warm queries: filesystem metadata is not immutable provenance.
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(record))
    .digest('hex');
  const existing = db.get<{ fingerprint: string; version: number }>(sql`
    SELECT fingerprint, version FROM document_index WHERE document_id=${record.id}`);
  if (existing?.version === VERSION && existing.fingerprint === fingerprint)
    return;
  const sources = chunks(record);
  db.transaction(() => {
    db.run(sql`DELETE FROM document_index WHERE document_id=${record.id}`);
    db.run(
      sql`INSERT INTO document_index VALUES(${record.id},${VERSION},${fingerprint},${sources.length})`,
    );
    for (const [ordinal, source] of sources.entries())
      db.run(sql`INSERT INTO document_chunks(document_id,ordinal,start_line,end_line,text)
        VALUES(${record.id},${ordinal},${source.startLine},${source.endLine},${source.text})`);
  });
}

// Export the actual query for EXPLAIN in the benchmark, not a hand-copied plan.
export function documentSearchSQL(ids: string[], query: string): SQL {
  // UUIDs become one exact unicode61 token, without changing text tokenization.
  // Bind the entire MATCH expression; reject anything that could be FTS syntax.
  const keys = ids.map((id) => {
    const key = id.replaceAll('-', '').toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(key)) throw new Error('Invalid document ID');
    return `document_key:"${key}"`;
  });
  const scoped = (terms: string) =>
    `(${keys.join(' OR ')}) AND text:(${terms})`;
  const selected = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  const order = sql.join(
    ids.map((id, index) => sql`WHEN ${id} THEN ${index}`),
    sql` `,
  );
  const match = documentMatch(query);
  return sql`SELECT c.document_id AS documentId, c.start_line AS startLine,
    c.end_line AS endLine, c.text FROM document_chunks c
    ${match ? sql`JOIN document_fts ON document_fts.rowid=c.id` : sql``}
    WHERE c.document_id IN (${selected})
    ${match ? sql`AND document_fts MATCH ${scoped(match)}` : query.trim() ? sql`AND 0` : sql``}
    ORDER BY ${
      match
        ? sql`${sql.join(
            match
              .split(' OR ')
              .map(
                (term) =>
                  sql`(c.id IN (SELECT rowid FROM document_fts WHERE document_fts MATCH ${scoped(term)}))`,
              ),
            sql` + `,
          )} DESC,`
        : sql``
    }
    CASE c.document_id ${order} END, c.ordinal LIMIT 8`;
}

export function retrieveIndexed(
  db: DB,
  records: DocumentRecord[],
  query: string,
): DocumentContext {
  for (const record of records) reconcile(db, record);
  const rows = db.all<{
    documentId: string;
    startLine: number;
    endLine: number;
    text: string;
  }>(
    documentSearchSQL(
      records.map((record) => record.id),
      query,
    ),
  );
  const total = records.reduce(
    (sum, record) =>
      sum +
      db.get<{ n: number }>(
        sql`SELECT chunk_count AS n FROM document_index WHERE document_id=${record.id}`,
      )!.n,
    0,
  );
  return {
    query,
    sources: rows.map((row) => {
      const record = records.find((record) => record.id === row.documentId)!;
      return { ...row, name: record.name, sha256: record.sha256 };
    }),
    limited: rows.length < total,
  };
}
