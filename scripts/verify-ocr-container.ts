import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  ocrDocumentFixtures,
  scannedPdf,
} from '../tests/fixtures/ocr-documents.js';

// Build first: docker build -t betterchat-ocr:verify .
const image = process.argv[2] ?? 'betterchat-ocr:verify';
const imageInfo = execFileSync(
  'docker',
  [
    'image',
    'inspect',
    image,
    '--format',
    '{{.Id}} user={{.Config.User}} arch={{.Architecture}}',
  ],
  { encoding: 'utf8' },
).trim();
assert.match(
  imageInfo,
  /user=node\b/,
  'The production image must configure the nonroot node user.',
);
console.log(imageInfo);
function run(format: string, bytes: Buffer) {
  const started = performance.now();
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--interactive',
      '--network',
      'none',
      '--read-only',
      '--memory',
      '512m',
      '--cpus',
      '1',
      '--pids-limit',
      '128',
      '--entrypoint',
      'node',
      image,
      '--max-old-space-size=128',
      'dist/server/services/document-worker.js',
      format,
    ],
    { input: bytes, encoding: 'utf8', timeout: 45_000, maxBuffer: 260_000 },
  );
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  console.log(
    JSON.stringify({
      format,
      status: result.status,
      milliseconds: Math.round(performance.now() - started),
      stderr: result.stderr,
    }),
  );
  return result;
}
for (const fixture of ocrDocumentFixtures()) {
  const result = run(fixture.name.split('.').at(-1)!, fixture.bytes);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout) as { content: string };
  assert.ok(output.content.replace(/\s+/g, ' ').includes(fixture.text));
  assert.ok(output.content.includes('English machine extraction'));
  console.log(`${fixture.name}: exact expected text recognized offline`);
}
const jpeg = ocrDocumentFixtures()[1]!.bytes;
const mixed = run('pdf', scannedPdf(jpeg, 2, false, true));
assert.equal(mixed.status, 0);
assert.ok(
  JSON.parse(mixed.stdout).content.includes(ocrDocumentFixtures()[1]!.text),
);
assert.ok(
  JSON.parse(mixed.stdout).content.includes('no meaningful English text found'),
);
const oversized = run('pdf', scannedPdf(jpeg, 2, 'after'));
assert.equal(
  oversized.status,
  1,
  'Oversized PDF page must fail the entire job, not become a blank-page notice.',
);
assert.equal(oversized.stdout, '');
console.log(
  'PASS: OCR works with no network, read-only root, nonroot image user, 512 MiB memory and one CPU; blank-page recovery and strict PDF rejection verified.',
);
