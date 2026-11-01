import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Parser heap is bounded, not total OS RSS. No caller environment reaches the parser. */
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
  return new Promise((resolve, reject) => {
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
    let size = 0;
    const chunks: Buffer[] = [];
    const finish = (error?: string, content?: string) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      child.kill('SIGKILL');
      if (error) reject(new Error(error));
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
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 260_000)
        finish('Document extracted output exceeds the limit.');
      else chunks.push(chunk);
    });
    child.on('close', (code) => {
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
    child.stdin.end(bytes);
    if (signal.aborted) cancel();
  });
}
