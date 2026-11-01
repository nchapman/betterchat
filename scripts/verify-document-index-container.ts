import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

// Build first: docker build -t betterchat-index:verify .
const image = process.argv[2] ?? 'betterchat-index:verify';
const info = execFileSync(
  'docker',
  [
    'image',
    'inspect',
    image,
    '--format',
    '{{.Id}} user={{.Config.User}} arch={{.Architecture}}',
  ],
  { encoding: 'utf8', timeout: 30000 },
);
assert.match(info, /user=node\b/);
console.log(info.trim());
const code = `
import assert from 'node:assert/strict';
import { sql } from 'drizzle-orm';
import { openDatabase } from './dist/server/db/database.js';
import { users } from './dist/server/db/schema.js';
import { DocumentService } from './dist/server/services/documents.js';
assert.notEqual(process.getuid(), 0);
let db = openDatabase('/proof');
for (const id of ['owner','other']) db.db.insert(users).values({id,username:id,displayName:id,role:'member',passwordHash:'unused',createdAt:0}).run();
let service = new DocumentService(db.db);
const own = service.upload('owner','budget.txt',Buffer.from('Café orbital budget 72\\nApproval ORCHID'),null);
const foreign = service.upload('other','foreign.txt',Buffer.from('Café private 999'),null);
const query = () => service.retrieve('owner',{documentIds:[own.id],query:'CAFE'});
const result = query();
assert.equal(result.sources.length,1);
assert.equal(result.sources[0].documentId,own.id);
assert.equal(result.sources[0].startLine,1);
assert.equal(result.sources[0].endLine,2);
assert.ok(result.sources[0].text.includes('ORCHID'));
assert.throws(()=>service.retrieve('owner',{documentIds:[foreign.id],query:'cafe'}));
db.db.run(sql.raw("CREATE TRIGGER prevent_rebuild BEFORE INSERT ON document_index BEGIN SELECT RAISE(ABORT,'Unexpected warm rebuild'); END;"));
db.close();
db = openDatabase('/proof');
service = new DocumentService(db.db);
assert.deepEqual(query(),result);
service.delete('owner',own.id);
assert.deepEqual(db.db.all(sql.raw("SELECT rowid FROM document_fts WHERE document_fts MATCH 'cafe'")),[]);
console.log(JSON.stringify({uid:process.getuid(),fts:true,restart:true,isolated:true,deletion:true,sources:result.sources.length}));
db.close();
`;
console.log(
  execFileSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'none',
      '--read-only',
      '--tmpfs',
      '/proof:rw,uid=1000,gid=1000,mode=700,size=64m',
      '--memory',
      '512m',
      '--cpus',
      '1',
      '--pids-limit',
      '128',
      '--entrypoint',
      'node',
      image,
      '--input-type=module',
      '-e',
      code,
    ],
    { encoding: 'utf8', timeout: 30000, maxBuffer: 100000 },
  ),
);
