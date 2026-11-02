import { CHILD_RSS_LIMIT, monitorChildRss } from './child-rss-monitor.js';
import { pdfAdmission } from './resource-admission.js';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const PDF_INPUT_LIMIT = 512_000;
export const PDF_OUTPUT_LIMIT = 8 * 1024 * 1024;
let active = 0;

export class PdfExportError extends Error {
  readonly status: 400 | 429 | 503;
  constructor(status: 400 | 429 | 503, message: string) {
    super(message);
    this.name = 'PdfExportError';
    this.status = status;
  }
}

const limitMessage =
  'PDF export exceeds its size or page limit. Use Markdown/JSON for oversized exports.';

/** Slots belong to live children, including children being killed; there is no queue. */
export async function exportPdf(
  text: string,
  signal: AbortSignal,
  ownerId?: string,
): Promise<Uint8Array> {
  if (signal.aborted) throw new PdfExportError(400, 'PDF export cancelled.');
  if (Buffer.byteLength(text, 'utf8') > PDF_INPUT_LIMIT)
    throw new PdfExportError(400, limitMessage);
  if (active >= 2)
    throw new PdfExportError(
      429,
      'PDF export is busy. Please retry shortly, or use Markdown/JSON.',
    );
  const lease = ownerId ? pdfAdmission.acquire(ownerId) : undefined;
  const releaseChild = lease?.retain();
  lease?.release();
  active++;
  const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  let stopRss = () => {};
  return new Promise<Uint8Array>((resolve, reject) => {
    let child;
    try {
      child = spawn(
        process.execPath,
        [
          '--max-old-space-size=128',
          fileURLToPath(
            new URL(`./pdf-export-worker.${extension}`, import.meta.url),
          ),
        ],
        { env: {}, stdio: ['pipe', 'pipe', 'ignore'] },
      );
    } catch {
      active--;
      releaseChild?.();
      reject(
        new PdfExportError(
          503,
          'PDF exporter could not start. Try Markdown/JSON.',
        ),
      );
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
    const fail = (status: 400 | 503, message: string) => {
      if (done) return;
      failure ??= new PdfExportError(status, message);
      cleanup();
      chunks.length = 0;
      if (!closed) child.kill('SIGKILL');
      else {
        done = true;
        reject(failure);
      }
    };
    const cancel = () => fail(400, 'PDF export cancelled.');
    const timer = setTimeout(
      () =>
        fail(
          503,
          'PDF export timed out (10 seconds). Use Markdown/JSON for oversized exports.',
        ),
      10_000,
    );
    signal.addEventListener('abort', cancel, { once: true });
    child.on('error', () =>
      fail(503, 'PDF exporter could not start. Try Markdown/JSON.'),
    );
    child.stdin.on('error', () =>
      fail(503, 'PDF exporter stopped unexpectedly. Try Markdown/JSON.'),
    );
    child.stdout.on('error', () =>
      fail(503, 'PDF exporter output failed. Try Markdown/JSON.'),
    );
    child.stdout.on('data', (chunk: Buffer) => {
      if (done || failure) return;
      size += chunk.length;
      if (size > PDF_OUTPUT_LIMIT) fail(400, limitMessage);
      else chunks.push(chunk);
    });
    // close also occurs after a failed spawn, and only after all stdio is closed.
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
      if (code === 2) return fail(400, limitMessage);
      if (code !== 0 || !size)
        return fail(
          503,
          'PDF export failed. Use Markdown/JSON for oversized exports.',
        );
      done = true;
      cleanup();
      resolve(new Uint8Array(Buffer.concat(chunks, size)));
    });
    stopRss = monitorChildRss(child, CHILD_RSS_LIMIT, (error) =>
      fail(503, `PDF exporter: ${error.message}`),
    );
    if (signal.aborted) cancel();
    else {
      try {
        child.stdin.end(text, 'utf8');
      } catch {
        fail(503, 'PDF exporter input failed. Try Markdown/JSON.');
      }
    }
  }).finally(() => stopRss());
}
