import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { sql } from 'drizzle-orm';
import { openDatabase } from '../src/server/db/database.js';
import { users } from '../src/server/db/schema.js';
import { DocumentService } from '../src/server/services/documents.js';
import { documentSearchSQL } from '../src/server/services/document-index.js';
const dir = mkdtempSync(join(tmpdir(), 'document-benchmark-'));
const database = openDatabase(dir);
try {
  database.db
    .insert(users)
    .values({
      id: 'bench',
      username: 'bench',
      displayName: 'bench',
      role: 'member',
      passwordHash: '',
      createdAt: 0,
    })
    .run();
  const service = new DocumentService(database.db);
  const text = 'alpha beta gamma source_code café project documentation\n'
    .repeat(2500)
    .slice(0, 125000);
  const ids = Array.from(
    { length: 20 },
    (_, i) => service.upload('bench', `${i}.txt`, Buffer.from(text), null).id,
  ).slice(0, 5);
  const query = 'alpha project';
  const delay = monitorEventLoopDelay({ resolution: 1 });
  delay.enable();
  for (const cold of [true, false]) {
    const times: number[] = [];
    for (let i = 0; i < 50; i++) {
      if (cold) database.db.run(sql`DELETE FROM document_index`);
      await new Promise((resolve) => setTimeout(resolve, 2));
      const start = performance.now();
      service.retrieve('bench', { documentIds: ids, query });
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    console.log(cold ? 'cold rebuild' : 'warm', {
      p50: times[25],
      p95: times[47],
      max: times[49],
    });
  }
  await new Promise((resolve) => setTimeout(resolve, 5));
  delay.disable();
  console.log('bytes/document', Buffer.byteLength(text), 'event loop ms', {
    p95: delay.percentile(95) / 1e6,
    max: delay.max / 1e6,
  });
  console.log(
    database.db.all(sql`EXPLAIN QUERY PLAN ${documentSearchSQL(ids, query)}`),
  );
} finally {
  database.close();
  rmSync(dir, { recursive: true, force: true });
}
