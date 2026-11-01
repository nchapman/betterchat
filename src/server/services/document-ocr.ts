import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import { imageSize } from 'image-size';

export class NoSupportedText extends Error {}
export const OCR_LABEL = '[OCR: English machine extraction; may be inaccurate]';
export function validateImageSignature(bytes: Uint8Array, format: string) {
  const head = Buffer.from(bytes.subarray(0, 8));
  const png = format === 'png';
  if (
    png
      ? !head
          .subarray(0, 8)
          .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : !head.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
  )
    throw new Error('File signature does not match its extension.');
}
export function validateImage(bytes: Uint8Array, format: string) {
  validateImageSignature(bytes, format);
  const dimensions = imageSize(bytes);
  if (dimensions.type !== (format === 'png' ? 'png' : 'jpg'))
    throw new Error('Invalid image format.');
  validateDimensions(dimensions.width, dimensions.height);
}
export function validateDimensions(width: number, height: number) {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    width > 4096 ||
    height > 4096 ||
    width * height > 4_000_000
  )
    throw new Error(
      'Image exceeds valid dimensions (4096px per edge, 4,000,000 pixels).',
    );
}
// Imported only inside the managed parser process. No caller paths or URLs.
export async function createOcr() {
  const require = createRequire(import.meta.url);
  const data = require('@tesseract.js-data/eng') as { langPath: string };
  if (!isAbsolute(data.langPath)) throw new Error('Missing local OCR data.');
  const { createWorker } = await import('tesseract.js');
  // Tesseract 7 loadLanguage uses CDN only when langPath is absent. Local read
  // errors propagate; initialize retries retain these options. `none` disables
  // both cache reads and writes. Node core/worker code is resolved locally.
  const worker = await createWorker('eng', 1, {
    langPath: data.langPath,
    cacheMethod: 'none',
    gzip: true,
    errorHandler: () => {},
  });
  return {
    async recognize(bytes: Buffer) {
      const result = await worker.recognize(bytes);
      const text = result.data.text.trim();
      if (!/[\p{L}\p{N}]/u.test(text)) throw new NoSupportedText();
      if (Buffer.byteLength(text) > 128_000)
        throw new Error('OCR text exceeds limit.');
      return `${OCR_LABEL}\n${text}\n`;
    },
    terminate: () => worker.terminate(),
  };
}
