import assert from 'node:assert/strict';
import { evidenceHeavyConversations } from '../tests/fixtures/evidence-backup.js';
import {
  compactBackup,
  expandBackup,
  type ExpandedBackup,
} from '../src/shared/backup.js';

const source: ExpandedBackup = {
  format: 'betterchat.backup',
  version: 1,
  exportedAt: new Date().toISOString(),
  projects: [],
  conversations: evidenceHeavyConversations(),
};
const sourceBytes = Buffer.byteLength(JSON.stringify(source));
let compact = compactBackup(source);
assert.deepEqual(expandBackup(compact), source);
const pack: number[] = [],
  unpack: number[] = [];
for (let n = 0; n < 5; n++) {
  let start = performance.now();
  compact = compactBackup(source);
  pack.push(performance.now() - start);
  start = performance.now();
  const expanded = expandBackup(compact);
  unpack.push(performance.now() - start);
  assert.equal(expanded.conversations.length, 20);
}
const stats = (values: number[]) => ({
  meanMs: values.reduce((a, b) => a + b, 0) / values.length,
  maxMs: Math.max(...values),
});
console.log(
  JSON.stringify(
    {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      conversations: 20,
      messages: 800,
      evidenceRecords: compact.evidence.length,
      sourceBytes,
      wireBytes: Buffer.byteLength(JSON.stringify(compact)),
      iterations: 5,
      pack: stats(pack),
      unpack: stats(unpack),
      processPeakRssMiB: process.resourceUsage().maxRSS / 1024,
    },
    null,
    2,
  ),
);
