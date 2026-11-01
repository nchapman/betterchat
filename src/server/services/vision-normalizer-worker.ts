import { createCanvas, loadImage } from '@napi-rs/canvas';
import { validateDimensions, validateImage } from './document-ocr.js';

const EACH = 2 * 1024 * 1024;
const WIRE = 4 * Math.ceil(EACH / 3) * 4 + 4096;
class LimitError extends Error {}
const fail = (error: unknown) =>
  process.exit(error instanceof LimitError ? 3 : 2);
process.stdin.on('error', fail);
process.stdout.on('error', fail);
// The encoder may synthesize its own ICC profile. Remove metadata segments too,
// without touching entropy-coded pixels or structural JPEG tables.
function stripMetadata(jpeg: Buffer): Buffer {
  const parts = [jpeg.subarray(0, 2)];
  let offset = 2;
  while (offset < jpeg.length) {
    if (jpeg[offset] !== 0xff) throw new Error();
    const marker = jpeg[offset + 1];
    if (marker === 0xda || marker === 0xd9) {
      parts.push(jpeg.subarray(offset));
      return Buffer.concat(parts);
    }
    const length = jpeg.readUInt16BE(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > jpeg.length) throw new Error();
    if (marker !== 0xe1 && marker !== 0xe2 && marker !== 0xfe)
      parts.push(jpeg.subarray(offset, end));
    offset = end;
  }
  throw new Error();
}
async function main() {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    const data = Buffer.from(chunk);
    size += data.length;
    if (size > WIRE) throw new LimitError();
    chunks.push(data);
  }
  const inputs = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 4)
    throw new Error();
  let total = 0;
  // Validate the entire batch before entering the native decoder. Never load URLs.
  const decoded = inputs.map((input) => {
    if (
      !input ||
      !['png', 'jpg', 'jpeg'].includes(input.format) ||
      typeof input.data !== 'string' ||
      input.data.length > 4 * Math.ceil(EACH / 3)
    )
      throw new Error();
    const bytes = Buffer.from(input.data, 'base64');
    if (bytes.toString('base64') !== input.data) throw new Error();
    total += bytes.length;
    if (bytes.length > EACH || total > EACH * 4) throw new LimitError();
    validateImage(bytes, input.format);
    return bytes;
  });
  const output = [];
  total = 0;
  for (const bytes of decoded) {
    const image = await loadImage(bytes);
    validateDimensions(image.width, image.height);
    const scale = Math.min(1, 1024 / Math.max(image.width, image.height));
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height);
    // Fresh canvas encoding carries no original EXIF, ICC, or comments.
    const jpeg = stripMetadata(await canvas.encode('jpeg', 85));
    total += jpeg.length;
    if (jpeg.length > EACH || total > EACH * 4) throw new LimitError();
    output.push({ data: jpeg.toString('base64'), width, height });
  }
  const json = JSON.stringify(output);
  if (Buffer.byteLength(json) > WIRE) throw new LimitError();
  process.stdout.write(json);
}
main().catch(fail);
