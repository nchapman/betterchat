import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

// Build first: docker build -t betterchat-vision:verify .
const image = process.argv[2] ?? 'betterchat-vision:verify';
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
import { normalizeVisionImages } from './dist/server/services/vision-normalizer.js';
import { createCanvas, loadImage } from '@napi-rs/canvas';
assert.notEqual(process.getuid(), 0);
const input = createCanvas(2000, 1000);
const ctx = input.getContext('2d');
ctx.fillStyle = '#ff0000';
ctx.fillRect(500, 250, 1000, 500);
const [result] = await normalizeVisionImages([{ bytes: input.toBuffer('image/png'), format: 'png' }], AbortSignal.timeout(15000));
assert.equal(result.width, 1024);
assert.equal(result.height, 512);
const bytes = Buffer.from(result.data);
assert.deepEqual([...bytes.subarray(0, 3)], [255, 216, 255]);
assert.ok(!bytes.includes('Exif') && !bytes.includes('ICC_PROFILE'));
const decoded = await loadImage(bytes);
const canvas = createCanvas(1024, 512);
const rendered = canvas.getContext('2d');
rendered.drawImage(decoded, 0, 0);
const center = [...rendered.getImageData(512, 256, 1, 1).data];
const corner = [...rendered.getImageData(10, 10, 1, 1).data];
assert.ok(center[0] > 200 && center[1] < 50 && center[2] < 50);
assert.ok(corner.slice(0, 3).every(value => value > 240));
console.log(JSON.stringify({ uid: process.getuid(), bytes: bytes.length, width: result.width, height: result.height, center, corner, rendered: true }));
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
    { encoding: 'utf8', timeout: 30000, maxBuffer: 100000 },
  ),
);
