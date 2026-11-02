import { CHILD_RSS_LIMIT, monitorChildRss } from './child-rss-monitor.js';
import { type ResourceLease } from './resource-admission.js';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { imageSize } from 'image-size';
import { validateImage } from './document-ocr.js';

const EACH = 2 * 1024 * 1024;
const TOTAL = 4 * EACH;
const WIRE = 4 * Math.ceil(EACH / 3) * 4 + 4096;
let active = 0;
export class VisionNormalizationError extends Error {
  constructor(
    public readonly status: 400 | 413 | 429 | 503,
    message: string,
  ) {
    super(message);
    this.name = 'VisionNormalizationError';
  }
}

/** Lossy JPEG, white background, first frame only. Linux RSS polling is not a sandbox. */
export async function normalizeVisionImages(
  inputs: { bytes: Uint8Array; format: 'png' | 'jpg' | 'jpeg' }[],
  signal: AbortSignal,
  lease?: ResourceLease,
): Promise<{ data: Uint8Array; width: number; height: number }[]> {
  const error = (status: 400 | 413 | 429 | 503, message: string) =>
    new VisionNormalizationError(status, message);
  if (signal.aborted) throw error(400, 'Image normalization cancelled.');
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 4)
    throw error(400, 'Provide between one and four images.');
  let total = 0;
  for (const input of inputs) {
    if (
      !input ||
      !(input.bytes instanceof Uint8Array) ||
      !['png', 'jpg', 'jpeg'].includes(input.format)
    )
      throw error(400, 'Only PNG and JPEG image bytes are supported.');
    total += input.bytes.byteLength;
    if (input.bytes.byteLength > EACH || total > TOTAL)
      throw error(
        413,
        'Images exceed the 2 MiB per image or 8 MiB batch limit.',
      );
    try {
      validateImage(input.bytes, input.format);
    } catch {
      throw error(
        400,
        'Invalid image header or dimensions (maximum 4096px per edge and 4,000,000 pixels).',
      );
    }
  }
  if (active >= 2)
    throw error(429, 'Image normalization is busy. Please retry shortly.');
  const payload = JSON.stringify(
    inputs.map(({ bytes, format }) => ({
      data: Buffer.from(bytes).toString('base64'),
      format,
    })),
  );
  const releaseChild = lease?.retain();
  active++;
  let stopRss = () => {};
  return new Promise<{ data: Uint8Array; width: number; height: number }[]>(
    (resolve, reject) => {
      const ts = import.meta.url.endsWith('.ts');
      let child;
      try {
        child = spawn(
          process.execPath,
          [
            '--max-old-space-size=128',
            ...(ts ? ['--import', 'tsx'] : []),
            fileURLToPath(
              new URL(
                `./vision-normalizer-worker.${ts ? 'ts' : 'js'}`,
                import.meta.url,
              ),
            ),
          ],
          { env: {}, stdio: ['pipe', 'pipe', 'ignore'] },
        );
      } catch {
        active--;
        releaseChild?.();
        reject(error(503, 'Image normalizer could not start.'));
        return;
      }
      let done = false;
      let closed = false;
      let failure: Error | undefined;
      let size = 0;
      const chunks: Buffer[] = [];
      const cleanup = () => {
        stopRss();
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      };
      const fail = (status: 400 | 413 | 503, message: string) => {
        if (done) return;
        failure ??= error(status, message);
        cleanup();
        chunks.length = 0;
        if (!closed) child.kill('SIGKILL');
        else {
          done = true;
          reject(failure);
        }
      };
      const cancel = () => fail(400, 'Image normalization cancelled.');
      const timer = setTimeout(
        () => fail(503, 'Image normalization timed out (10 seconds).'),
        10_000,
      );
      signal.addEventListener('abort', cancel, { once: true });
      child.on('error', () => fail(503, 'Image normalizer could not start.'));
      child.stdin.on('error', () =>
        fail(503, 'Image normalizer input failed.'),
      );
      child.stdout.on('error', () =>
        fail(503, 'Image normalizer output failed.'),
      );
      child.stdout.on('data', (chunk: Buffer) => {
        if (done || failure) return;
        size += chunk.length;
        if (size > WIRE) fail(413, 'Normalized images exceed output limits.');
        else chunks.push(chunk);
      });
      // Never release on abort/error: the slot belongs to the child until close.
      child.once('close', (code) => {
        closed = true;
        cleanup();
        active--;
        releaseChild?.();
        if (failure) {
          done = true;
          reject(failure);
          return;
        }
        if (done) return;
        if (code === 2) return fail(400, 'Image could not be decoded safely.');
        if (code === 3)
          return fail(413, 'Normalized images exceed output limits.');
        if (code !== 0) return fail(503, 'Image normalization failed.');
        try {
          const result = JSON.parse(
            Buffer.concat(chunks, size).toString('utf8'),
          );
          if (!Array.isArray(result) || result.length !== inputs.length)
            throw new Error();
          let bytes = 0;
          const images = result.map((item) => {
            if (
              typeof item.data !== 'string' ||
              item.data.length > 4 * Math.ceil(EACH / 3) ||
              !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
                item.data,
              )
            )
              throw new Error();
            const data = Buffer.from(item.data, 'base64');
            bytes += data.length;
            if (!data.length || data.length > EACH || bytes > TOTAL)
              throw new Error();
            validateImage(data, 'jpg');
            const dimensions = imageSize(data);
            if (
              dimensions.width !== item.width ||
              dimensions.height !== item.height ||
              item.width > 1024 ||
              item.height > 1024
            )
              throw new Error();
            return {
              data: new Uint8Array(data),
              width: item.width as number,
              height: item.height as number,
            };
          });
          done = true;
          cleanup();
          resolve(images);
        } catch {
          fail(503, 'Image normalizer returned invalid output.');
        }
      });
      stopRss = monitorChildRss(child, CHILD_RSS_LIMIT, (error) =>
        fail(503, `Image normalizer: ${error.message}`),
      );
      if (signal.aborted) cancel();
      else {
        try {
          child.stdin.end(payload);
        } catch {
          fail(503, 'Image normalizer input failed.');
        }
      }
    },
  ).finally(() => stopRss());
}
