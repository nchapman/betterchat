import { createRequire } from 'node:module';
import type { Worker } from 'tesseract.js';

/** English OCR with a single lazily started tesseract.js worker. */
let worker: Promise<Worker> | undefined;

async function startWorker() {
  const require = createRequire(import.meta.url);
  // Ship language data with the app instead of downloading it at runtime.
  const { langPath } = require('@tesseract.js-data/eng') as {
    langPath: string;
  };
  const { createWorker } = await import('tesseract.js');
  return createWorker('eng', 1, { langPath, cacheMethod: 'none', gzip: true });
}

/** Returns recognized text, or an empty string when nothing legible is found. */
export async function recognizeText(image: Buffer): Promise<string> {
  worker ??= startWorker().catch((error: unknown) => {
    worker = undefined;
    throw error;
  });
  const { data } = await (await worker).recognize(image);
  const text = data.text.trim();
  return /[\p{L}\p{N}]{2}/u.test(text) ? text : '';
}

export async function stopOcr() {
  const current = worker;
  worker = undefined;
  await (await current)?.terminate();
}
