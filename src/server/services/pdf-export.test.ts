import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { exportPdf, PDF_INPUT_LIMIT } from './pdf-export.js';

const signal = () => new AbortController().signal;
// Sequential: these tests deliberately exercise the process-wide admission limit.
describe('PDF export real subprocess', { concurrent: false }, () => {
  it('wraps and paginates literal multilingual text without active content or truncation', async () => {
    const bytes = await exportPdf(
      'café Ελληνικά Привет 😀\u0001\n<script>alert(1)</script> https://example.com\n' +
        'W'.repeat(2500) +
        '\n' +
        'Transcript line\n'.repeat(150) +
        'ENDING_SENTINEL',
      signal(),
    );
    const pdf = await getDocument({ data: bytes }).promise;
    try {
      expect(pdf.numPages).toBeGreaterThan(2);
      expect(await pdf.getJSActions()).toBeNull();
      const texts: string[] = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        expect(await page.getAnnotations()).toEqual([]);
        const content = await page.getTextContent();
        texts.push(
          content.items.map((item) => ('str' in item ? item.str : '')).join(''),
        );
      }
      const text = texts.join('');
      for (const expected of [
        'café',
        'Ελληνικά',
        'Привет',
        '[U+1F600]',
        '[U+0001]',
        '<script>alert(1)</script>',
        'https://example.com',
        'ENDING_SENTINEL',
      ])
        expect(text).toContain(expected);
      expect((text.match(/W/g) ?? []).length).toBe(2500);
      expect(text.endsWith('ENDING_SENTINEL')).toBe(true);
    } finally {
      await pdf.destroy();
    }
  }, 15_000);

  it('rejects UTF-8 oversized input and pre-abort without taking slots', async () => {
    await expect(
      exportPdf('é'.repeat(PDF_INPUT_LIMIT / 2 + 1), signal()),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('Markdown/JSON'),
    });
    const controller = new AbortController();
    controller.abort();
    await expect(exportPdf('text', controller.signal)).rejects.toMatchObject({
      status: 400,
    });
    await Promise.all([exportPdf('one', signal()), exportPdf('two', signal())]);
  });

  it('rejects a second export by the same account while another account can render', async () => {
    const owner = crypto.randomUUID();
    const first = exportPdf('First account', signal(), owner);
    await expect(
      exportPdf('Duplicate active export', signal(), owner),
    ).rejects.toMatchObject({ status: 429 });
    const other = exportPdf('Other account', signal(), crypto.randomUUID());
    for (const bytes of await Promise.all([first, other]))
      expect(bytes).toBeInstanceOf(Uint8Array);
    await expect(
      exportPdf('Recovered account', signal(), owner),
    ).resolves.toBeInstanceOf(Uint8Array);
  });

  it('rejects saturation and retains cancelled slots until children close', async () => {
    const a = new AbortController();
    const b = new AbortController();
    const first = exportPdf('hello', a.signal);
    const second = exportPdf('hello', b.signal);
    const results = Promise.allSettled([first, second]);
    await expect(exportPdf('third', signal())).rejects.toMatchObject({
      status: 429,
    });
    a.abort();
    b.abort();
    await expect(exportPdf('still busy', signal())).rejects.toMatchObject({
      status: 429,
    });
    expect(
      (await results).every((result) => result.status === 'rejected'),
    ).toBe(true);
    // Poll admission, not internal state, until OS close events release both slots.
    await expect
      .poll(
        async () => {
          const result = await Promise.allSettled([
            exportPdf('recovered one', signal()),
            exportPdf('recovered two', signal()),
          ]);
          return result.every((item) => item.status === 'fulfilled');
        },
        { timeout: 5000, interval: 100 },
      )
      .toBe(true);
  });

  it('rejects worker page overflow rather than returning a partial PDF', async () => {
    await expect(
      exportPdf('\n'.repeat(15_000), signal()),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('Markdown/JSON'),
    });
    await expect(
      exportPdf('after page overflow', signal()),
    ).resolves.toBeInstanceOf(Uint8Array);
  }, 15_000);
});
