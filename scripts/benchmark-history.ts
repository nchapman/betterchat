import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../src/server/db/database.js';
import { users } from '../src/server/db/schema.js';
import { SqliteConversationPersistence } from '../src/server/chat/persistence.js';
import { historyPageSchema } from '../src/shared/history.js';

const dir = mkdtempSync(join(tmpdir(), 'betterchat-history-benchmark-'));
let database: ReturnType<typeof openDatabase> | undefined;
try {
  database = openDatabase(dir);
  const ownerId = randomUUID();
  database.db
    .insert(users)
    .values({
      id: ownerId,
      username: ownerId,
      displayName: 'Benchmark',
      role: 'member',
      passwordHash: 'not-a-login',
      createdAt: Date.now(),
    })
    .run();
  const persistence = new SqliteConversationPersistence(database.db, () => 123);
  database.db.transaction(() => {
    for (let i = 0; i < 1000; i++)
      persistence.create(ownerId, {
        id: randomUUID(),
        revision: 0,
        run: null,
        messages: [
          { id: randomUUID(), role: 'user', text: `History ${i}` },
          {
            id: randomUUID(),
            role: 'assistant',
            text: 'Large transcript body. '.repeat(1000),
          },
        ],
      });
  });
  const storedBytes = (
    database.db.$client
      .prepare(
        'SELECT sum(length(CAST(state AS BLOB))) AS bytes FROM conversations',
      )
      .get() as { bytes: number }
  ).bytes;
  const elapsed: number[] = [];
  let maxWireBytes = 0;
  for (let repeat = 0; repeat < 10; repeat++) {
    const seen = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    do {
      assert(++pages <= 20, 'Pagination did not terminate at 20 pages');
      const start = performance.now();
      const page = persistence.historyPage(ownerId, {
        archived: 'false',
        cursor,
      });
      elapsed.push(performance.now() - start);
      historyPageSchema.parse(page);
      maxWireBytes = Math.max(
        maxWireBytes,
        Buffer.byteLength(JSON.stringify(page)),
      );
      for (const item of page.items) {
        assert(!seen.has(item.id));
        seen.add(item.id);
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    assert.equal(seen.size, 1000);
  }
  const queryPlan = database.db.$client
    .prepare(
      'EXPLAIN QUERY PLAN SELECT * FROM conversation_summaries WHERE owner_id = ? AND archived = 0 ORDER BY pinned DESC, updated_at DESC, id DESC LIMIT 51',
    )
    .all(ownerId);
  assert.match(JSON.stringify(queryPlan), /summaries_owner_history_idx/);
  assert.doesNotMatch(JSON.stringify(queryPlan), /TEMP B-TREE/);
  assert(maxWireBytes < 20_000);
  elapsed.sort((a, b) => a - b);
  console.log(
    JSON.stringify(
      {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        conversations: 1000,
        storedBytes,
        pageSize: 50,
        measuredPages: elapsed.length,
        maxWireBytes,
        meanMs: elapsed.reduce((a, b) => a + b, 0) / elapsed.length,
        p95Ms: elapsed[Math.floor(elapsed.length * 0.95)],
        maxMs: elapsed.at(-1),
        queryPlan,
      },
      null,
      2,
    ),
  );
} finally {
  database?.close();
  rmSync(dir, { recursive: true, force: true });
}
