import { CHILD_RSS_LIMIT, monitorChildRss } from './child-rss-monitor.js';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Empty environment, bounded heap, and Linux RSS watchdog; not a sandbox. */
export async function extractDocument(
  name: string,
  bytes: Uint8Array,
  signal: AbortSignal,
): Promise<{ content: string }> {
  const format = name.split('.').at(-1)?.toLowerCase();
  if (
    !format ||
    !['pdf', 'docx', 'xlsx', 'png', 'jpg', 'jpeg'].includes(format)
  )
    throw new Error('Unsupported document format.');
  if (!bytes.length || bytes.length > 2_000_000)
    throw new Error('Document must be between 1 and 2,000,000 bytes.');
  if (signal.aborted) throw new Error('Document extraction cancelled.');
  const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  let stopRss = () => {};
  return new Promise<{ content: string }>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '--max-old-space-size=128',
        fileURLToPath(
          new URL(`./document-worker.${extension}`, import.meta.url),
        ),
        format,
      ],
      { env: {}, stdio: ['pipe', 'pipe', 'ignore'] },
    );
    let done = false;
    let closed = false;
    let failure: string | undefined;
    let size = 0;
    const chunks: Buffer[] = [];
    const finish = (error?: string, content?: string) => {
      if (done) return;
      clearTimeout(timer);
      stopRss();
      signal.removeEventListener('abort', cancel);
      if (error) failure ??= error;
      if (!closed) {
        chunks.length = 0;
        child.kill('SIGKILL');
        return;
      }
      done = true;
      if (failure) reject(new Error(failure));
      else resolve({ content: content! });
    };
    const cancel = () => finish('Document extraction cancelled.');
    const timer = setTimeout(
      () => finish('Document extraction timed out (30 seconds).'),
      30_000,
    );
    signal.addEventListener('abort', cancel, { once: true });
    child.on('error', () => finish('Document parser could not start.'));
    child.stdin.on('error', () =>
      finish('Document parser stopped unexpectedly.'),
    );
    child.stdout.on('error', () => finish('Document parser output failed.'));
    child.stdout.on('data', (chunk: Buffer) => {
      if (failure || done) return;
      size += chunk.length;
      if (size > 260_000)
        finish('Document extracted output exceeds the limit.');
      else chunks.push(chunk);
    });
    child.once('close', (code) => {
      closed = true;
      stopRss();
      if (failure) return finish(failure);
      if (done) return;
      if (code === 2)
        return finish(
          'No supported document text; English OCR found no meaningful text, or the document contains unsupported content.',
        );
      if (code !== 0)
        return finish(
          'Document could not be parsed; it may be malformed, encrypted, or exceed extraction limits.',
        );
      try {
        const result: unknown = JSON.parse(
          Buffer.concat(chunks).toString('utf8'),
        );
        if (
          !result ||
          typeof result !== 'object' ||
          !('content' in result) ||
          typeof result.content !== 'string' ||
          !result.content.trim() ||
          Buffer.byteLength(result.content) > 128_000
        )
          return finish(
            'Document has no supported text, or exceeds the text limit.',
          );
        finish(undefined, result.content);
      } catch {
        finish('Document parser returned invalid output.');
      }
    });
    stopRss = monitorChildRss(child, CHILD_RSS_LIMIT, (error) =>
      finish(`Document parser: ${error.message}`),
    );
    try {
      child.stdin.end(bytes);
    } catch {
      finish('Document parser input failed.');
    }
    if (signal.aborted) cancel();
  }).finally(() => stopRss());
}
