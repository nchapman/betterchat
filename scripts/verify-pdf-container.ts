import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

// Build first: docker build -t betterchat-pdf:verify .
const image = process.argv[2] ?? 'betterchat-pdf:verify';
const info = execFileSync(
  'docker',
  [
    'image',
    'inspect',
    image,
    '--format',
    '{{.Id}} user={{.Config.User}} arch={{.Architecture}}',
  ],
  { encoding: 'utf8' },
);
assert.match(info, /user=node\b/);
console.log(info.trim());
const code = `
import assert from 'node:assert/strict';
import { exportPdf } from './dist/server/services/pdf-export.js';
import { createCanvas, DOMMatrix, ImageData, Path2D } from '@napi-rs/canvas';
Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
assert.notEqual(process.getuid(), 0);
const bytes = await exportPdf('Café Привет PDF_OFFLINE_OK 🌱', AbortSignal.timeout(10000));
const length = bytes.length;
const pdf = await getDocument({ data: bytes, isEvalSupported: false, stopAtErrors: true }).promise;
const page = await pdf.getPage(1);
const content = await page.getTextContent();
const text = content.items.map(item => 'str' in item ? item.str : '').join(' ');
assert.ok(text.includes('Café Привет PDF_OFFLINE_OK [U+1F331]'));
assert.equal(await pdf.getJSActions(), null);
assert.deepEqual(await page.getAnnotations(), []);
const viewport = page.getViewport({ scale: 1 });
await page.getOperatorList();
const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
const context = canvas.getContext('2d');
await page.render({ canvas, canvasContext: context, viewport }).promise;
assert.ok(context.getImageData(0, 0, canvas.width, canvas.height).data.some((v, i) => i % 4 !== 3 && v < 128));
console.log(JSON.stringify({ uid: process.getuid(), bytes: length, pages: pdf.numPages, text, rendered: true }));
await pdf.destroy();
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
      '--input-type=module',
      '-e',
      code,
    ],
    { encoding: 'utf8', timeout: 30_000, maxBuffer: 100_000 },
  ),
);
