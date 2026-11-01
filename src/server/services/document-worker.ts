import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
const ocrModule = new URL(
  import.meta.url.endsWith('.ts') ? './document-ocr.ts' : './document-ocr.js',
  import.meta.url,
);
const { createOcr, validateImage, validateDimensions, NoSupportedText } =
  (await import(ocrModule.href)) as typeof import('./document-ocr.js');
import { fromBuffer } from 'yauzl';
import { SaxesParser } from 'saxes';
import { posix } from 'node:path';

function fail(): never {
  throw new Error('Unsupported or oversized document');
}
let ocr: Awaited<ReturnType<typeof createOcr>> | undefined;
async function recognize(bytes: Buffer) {
  ocr ??= await createOcr();
  return ocr.recognize(bytes);
}
let output = '';
function append(text: string) {
  if (Buffer.byteLength(output) + Buffer.byteLength(text) > 128_000) fail();
  output += text;
}

type Tag = { name: string; attributes: Record<string, string> };
function xml(
  text: string,
  open: (tag: Tag) => void,
  close: (name: string) => void,
  textEvent: (text: string) => void,
) {
  const parser = new SaxesParser();
  let depth = 0;
  parser.on('doctype', fail);
  parser.on('error', fail);
  parser.on('opentag', (tag) => {
    if (++depth > 128) fail();
    open(tag);
  });
  parser.on('closetag', (tag) => {
    close(tag.name);
    depth--;
  });
  parser.on('text', textEvent);
  parser.on('cdata', textEvent);
  parser.write(text).close();
}
const local = (name: string) => name.split(':').at(-1)!;
async function unzip(bytes: Buffer): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    fromBuffer(
      bytes,
      { lazyEntries: true, validateEntrySizes: true, strictFileNames: true },
      (error, zip) => {
        if (error || !zip) return reject(new Error('Invalid ZIP'));
        const files = new Map<string, string>();
        const names = new Set<string>();
        let count = 0;
        let total = 0;
        const stop = () => {
          zip.close();
          reject(new Error('Unsafe or oversized ZIP'));
        };
        zip.on('error', stop);
        zip.on('end', () => resolve(files));
        zip.on('entry', (entry) => {
          const name = entry.fileName;
          if (
            ++count > 1000 ||
            names.has(name) ||
            name.includes('\\') ||
            name.startsWith('/') ||
            name.split('/').includes('..') ||
            entry.generalPurposeBitFlag & 1 ||
            /vbaProject|macros/i.test(name)
          )
            return stop();
          names.add(name);
          total += entry.uncompressedSize;
          const isXml = /\.(xml|rels)$/i.test(name);
          if (
            total > 8_000_000 ||
            (isXml && entry.uncompressedSize > 2_000_000)
          )
            return stop();
          // Stream every member so actual expansion is validated, including ignored media.
          zip.openReadStream(entry, (err, stream) => {
            if (err || !stream) return stop();
            let size = 0;
            const chunks: Buffer[] = [];
            stream.on('error', stop);
            stream.on('data', (chunk: Buffer) => {
              size += chunk.length;
              if (
                size > entry.uncompressedSize ||
                size > 8_000_000 ||
                (isXml && size > 2_000_000)
              ) {
                stream.destroy();
                stop();
                return;
              }
              if (isXml) chunks.push(chunk);
            });
            stream.on('end', () => {
              if (isXml)
                files.set(name, Buffer.concat(chunks).toString('utf8'));
              zip.readEntry();
            });
          });
        });
        zip.readEntry();
      },
    );
  });
}
async function office(bytes: Buffer, format: string) {
  const files = await unzip(bytes);
  // Validate ALL XML, even unused parts. Relationships are never fetched.
  for (const text of files.values())
    xml(
      text,
      () => {},
      () => {},
      () => {},
    );
  const required = (name: string) => files.get(name) ?? fail();
  if (format === 'docx') {
    let inText = false;
    xml(
      required('word/document.xml'),
      (tag) => {
        const name = local(tag.name);
        if (name === 't') inText = true;
        if (name === 'tab') append('\t');
        if (name === 'br' || name === 'cr') append('\n');
      },
      (tag) => {
        const name = local(tag);
        if (name === 't') inText = false;
        if (name === 'p') append('\n');
      },
      (text) => {
        if (inText) append(text);
      },
    );
    return;
  }
  const strings: string[] = [];
  let current = '';
  let inText = false;
  if (files.has('xl/sharedStrings.xml'))
    xml(
      required('xl/sharedStrings.xml'),
      (tag) => {
        if (local(tag.name) === 'si') current = '';
        if (local(tag.name) === 't') inText = true;
      },
      (tag) => {
        if (local(tag) === 't') inText = false;
        if (local(tag) === 'si') {
          if (strings.length >= 10000) fail();
          strings.push(current);
        }
      },
      (text) => {
        if (inText) current += text;
      },
    );
  const ignoredRelationships = new Set<string>();
  const relationships = new Map<string, { target: string; type: string }>();
  xml(
    required('xl/_rels/workbook.xml.rels'),
    (tag) => {
      if (local(tag.name) !== 'Relationship') return;
      const { Id, Target, Type } = tag.attributes;
      if (
        tag.attributes.TargetMode === 'External' ||
        /^[a-z][a-z0-9+.-]*:/i.test(Target ?? '') ||
        Target?.startsWith('//') ||
        Target?.includes('\\')
      ) {
        if (Id) ignoredRelationships.add(Id);
        return;
      }
      if (!Id || !Target || !Type || relationships.has(Id)) fail();
      relationships.set(Id, { target: Target, type: Type });
    },
    () => {},
    () => {},
  );
  const sheets: { name: string; path: string }[] = [];
  xml(
    required('xl/workbook.xml'),
    (tag) => {
      if (local(tag.name) === 'sheet') {
        if (ignoredRelationships.has(tag.attributes['r:id'] ?? '')) return;
        const relationship = relationships.get(tag.attributes['r:id'] ?? '');
        if (!relationship) fail();
        const name = tag.attributes.name ?? 'Unnamed';
        if (!relationship.type.endsWith('/worksheet')) {
          append(`Sheet: ${name} [non-worksheet content not extracted]\n`);
          return;
        }
        const path = relationship.target.startsWith('/')
          ? relationship.target.slice(1)
          : posix.normalize(`xl/${relationship.target}`);
        if (
          !path.startsWith('xl/') ||
          !path.endsWith('.xml') ||
          sheets.length >= 1000
        )
          fail();
        sheets.push({ name, path });
      }
    },
    () => {},
    () => {},
  );
  if (!sheets.length) throw new NoSupportedText();
  let cells = 0;
  for (const sheet of sheets) {
    append(`Sheet: ${sheet.name}\n`);
    let type = '',
      value = '',
      reference = '',
      capture = false,
      formula = false;
    let row = 0;
    xml(
      required(sheet.path),
      (tag) => {
        const name = local(tag.name);
        if (name === 'row') {
          row++;
          append(`Row ${tag.attributes.r ?? row}:`);
        }
        if (name === 'c') {
          if (++cells > 10000) fail();
          type = tag.attributes.t ?? '';
          reference = tag.attributes.r ?? '';
          value = '';
          formula = false;
        }
        if (name === 'f') formula = true;
        if (name === 'v' || name === 't') capture = true;
      },
      (tag) => {
        const name = local(tag);
        if (name === 'v' || name === 't') capture = false;
        if (name === 'c') {
          if (type === 's') {
            if (!/^\d+$/.test(value)) fail();
            value = strings[Number(value)] ?? fail();
          }
          append(
            ` ${reference}=${formula ? '[cached formula value] ' : ''}${value}${formula && !value ? '[unavailable]' : ''};`,
          );
        }
        if (name === 'row') append('\n');
      },
      (text) => {
        if (capture) value += text;
      },
    );
  }
}
async function pdf(bytes: Buffer) {
  const { createCanvas, DOMMatrix, ImageData, Path2D } =
    await import('@napi-rs/canvas');
  Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
  class CanvasFactory {
    create(width: number, height: number) {
      validateDimensions(width, height);
      const canvas = createCanvas(width, height);
      return { canvas, context: canvas.getContext('2d') };
    }
    reset(
      target: ReturnType<CanvasFactory['create']>,
      width: number,
      height: number,
    ) {
      validateDimensions(width, height);
      // Shrink first: valid final dimensions can otherwise create an oversized
      // intermediate surface when changing from portrait to landscape.
      target.canvas.height = 1;
      target.canvas.width = width;
      target.canvas.height = height;
    }
    destroy(target: ReturnType<CanvasFactory['create']>) {
      target.canvas.width = target.canvas.height = 1;
    }
  }
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({
    data: new Uint8Array(bytes),
    CanvasFactory,
    isEvalSupported: false,
    useWorkerFetch: false,
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
    standardFontDataUrl:
      join(
        dirname(
          createRequire(import.meta.url).resolve('pdfjs-dist/package.json'),
        ),
        'standard_fonts',
      ) + '/',
    maxImageSize: 4_000_000,
    // Do not silently discard oversized or corrupt embedded images.
    stopAtErrors: true,
  });
  try {
    const document = await task.promise;
    if (document.numPages > 50) fail();
    let hasText = false;
    let scannedPages = 0;
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const page = await document.getPage(pageNumber);
      append(`Page ${pageNumber}\n`);
      let pageHasText = false;
      const reader = page.streamTextContent().getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const item of value.items)
          if ('str' in item) {
            if (item.str.trim()) hasText = pageHasText = true;
            append(item.str + (item.hasEOL ? '\n' : ' '));
          }
      }
      if (!pageHasText) {
        if (++scannedPages > 10) fail();
        const base = page.getViewport({ scale: 1 });
        if (
          !Number.isFinite(base.width) ||
          !Number.isFinite(base.height) ||
          base.width <= 0 ||
          base.height <= 0
        )
          fail();
        const scale = Math.min(
          2,
          4096 / base.width,
          4096 / base.height,
          Math.sqrt(4_000_000 / (base.width * base.height)),
        );
        const viewport = page.getViewport({ scale });
        const width = Math.floor(viewport.width),
          height = Math.floor(viewport.height);
        validateDimensions(width, height);
        // PDF.js 5.6.205 needs our pinned strict-error patch: rendering alone
        // can resolve after a failed operator stream and expose a partial page.
        await page.getOperatorList();
        const canvas = createCanvas(width, height);
        try {
          await page.render({
            canvas: canvas as unknown as Parameters<
              typeof page.render
            >[0]['canvas'],
            canvasContext: canvas.getContext('2d') as unknown as Parameters<
              typeof page.render
            >[0]['canvasContext'],
            viewport,
          }).promise;
          try {
            append(await recognize(canvas.toBuffer('image/png')));
            hasText = true;
          } catch (error) {
            if (!(error instanceof NoSupportedText)) throw error;
            append(
              '[OCR: no meaningful English text found; inspect the original page]\n',
            );
          }
        } finally {
          // Native pixel storage is outside the V8 heap limit.
          canvas.width = canvas.height = 1;
        }
      }
      append('\n');
      page.cleanup();
    }
    if (!hasText) throw new NoSupportedText();
  } finally {
    await task.destroy();
  }
}

// Keep stdout strictly protocol-only; libraries must not leak diagnostics.
console.log = console.warn = console.error = console.info = () => {};
try {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 2_000_000) fail();
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (!bytes.length) fail();
  const format = process.argv[2];
  if (format === 'pdf') await pdf(bytes);
  else if (format === 'docx' || format === 'xlsx') await office(bytes, format);
  else if (['png', 'jpg', 'jpeg'].includes(format ?? '')) {
    validateImage(bytes, format!);
    append(await recognize(bytes));
  } else fail();
  if (!output.trim()) throw new NoSupportedText();
  const response = JSON.stringify({ content: output });
  if (Buffer.byteLength(response) > 260_000) fail();
  process.stdout.write(response);
} catch (error) {
  // Only static exit codes cross the boundary; never expose parser diagnostics.
  process.exitCode = error instanceof NoSupportedText ? 2 : 1;
} finally {
  await ocr?.terminate();
}
