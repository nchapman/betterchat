import PDFDocument from 'pdfkit';
import { openSync } from 'fontkit';
import { fileURLToPath } from 'node:url';

// Independently enforce limits: this process is not a trusted input boundary.
const INPUT_LIMIT = 512_000;
const EXPANDED_LIMIT = INPUT_LIMIT * 8;
class LimitError extends Error {}
const fail = (error: unknown) =>
  process.exit(error instanceof LimitError ? 2 : 1);
process.stdin.on('error', fail);
process.stdout.on('error', fail);

async function main() {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > INPUT_LIMIT) throw new LimitError();
    chunks.push(bytes);
  }
  const path = fileURLToPath(
    new URL('../../../assets/pdf/NotoSans-Regular.ttf', import.meta.url),
  );
  const font = openSync(path);
  if (!('hasGlyphForCodePoint' in font))
    throw new Error('Expected a single font');
  let text = '';
  for (const char of Buffer.concat(chunks).toString('utf8')) {
    const cp = char.codePointAt(0)!;
    if (char === '\n') text += char;
    else if (char === '\t') text += '    ';
    else if (cp < 32 || !font.hasGlyphForCodePoint(cp))
      text += `[U+${cp.toString(16).toUpperCase().padStart(4, '0')}]`;
    else text += char;
    if (text.length > EXPANDED_LIMIT) throw new LimitError();
  }
  const doc = new PDFDocument({ size: 'A4', margin: 40, autoFirstPage: false });
  doc.on('error', fail);
  let pages = 0;
  doc.on('pageAdded', () => {
    if (++pages > 200) throw new LimitError();
  });
  doc.pipe(process.stdout);
  doc.addPage();
  doc.font(path).fontSize(10);
  doc.text(
    'Plain-text transcript. Unsupported glyphs/control chars are escaped as [U+XXXX]. Markdown/JSON retain original text.',
  );
  doc.moveDown();
  // Literal text only. PDFKit wraps even unbroken words and adds pages automatically.
  // Render line by line to avoid shaping a whole adversarial multiline transcript at once.
  for (const line of text.split('\n')) doc.text(line || '\n');
  doc.end();
}

main().catch(fail);
