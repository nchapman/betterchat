import { createRequire } from 'node:module';
import { dirname, extname, join } from 'node:path';
import { HttpError } from '../http.js';
import { recognizeText } from './ocr.js';

/** Scanned pages beyond this are skipped; OCR takes seconds per page. */
const MAX_OCR_PAGES = 20;
/** Extracted text beyond this is cut off (about 500k tokens). */
const MAX_TEXT_LENGTH = 2_000_000;

const IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);
const DOCX =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function isImage(mediaType: string) {
  return IMAGE_TYPES.has(mediaType);
}

/** Normalizes the media type, inferring it from the extension when vague. */
export function detectMediaType(name: string, declared: string) {
  const byExtension: Record<string, string> = {
    '.pdf': 'application/pdf',
    '.docx': DOCX,
    '.xlsx': XLSX,
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
  };
  const inferred = byExtension[extname(name).toLowerCase()];
  if (inferred) return inferred;
  return declared && declared !== 'application/octet-stream'
    ? declared
    : 'text/plain';
}

/**
 * Extracts readable text from an uploaded file. Returns null when a supported
 * file simply has no text (for example a photo without words).
 */
export async function extractText(
  mediaType: string,
  bytes: Buffer,
): Promise<string | null> {
  let text: string | null;
  if (mediaType === 'application/pdf') text = await pdfText(bytes);
  else if (mediaType === DOCX) text = await docxText(bytes);
  else if (mediaType === XLSX) text = await xlsxText(bytes);
  else if (isImage(mediaType)) text = await imageText(mediaType, bytes);
  else text = plainText(bytes);
  if (!text?.trim()) return null;
  return text.length > MAX_TEXT_LENGTH ? text.slice(0, MAX_TEXT_LENGTH) : text;
}

function plainText(bytes: Buffer) {
  const text = bytes.toString('utf8');
  if (text.includes('\u0000') || text.includes('\uFFFD'))
    throw new HttpError(
      415,
      'This file type is not supported. Try PDF, Word, Excel, images, or text.',
    );
  return text;
}

async function imageText(mediaType: string, bytes: Buffer) {
  // Tesseract cannot read animated GIFs reliably; vision models still can.
  if (mediaType === 'image/gif') return null;
  return (await recognizeText(bytes)) || null;
}

async function docxText(bytes: Buffer) {
  const mammoth = await import('mammoth');
  const { value } = await mammoth.extractRawText({ buffer: bytes });
  return value;
}

async function xlsxText(bytes: Buffer) {
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes as unknown as ArrayBuffer);
  const sheets: string[] = [];
  workbook.eachSheet((sheet) => {
    const rows: string[] = [];
    sheet.eachRow((row) => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell) => cells.push(cell.text));
      rows.push(cells.join('\t'));
    });
    sheets.push(`## Sheet: ${sheet.name}\n${rows.join('\n')}`);
  });
  return sheets.join('\n\n');
}

async function pdfText(bytes: Buffer) {
  const canvas = await import('@napi-rs/canvas');
  // PDF.js expects these browser globals when rendering scanned pages.
  Object.assign(globalThis, {
    DOMMatrix: canvas.DOMMatrix,
    ImageData: canvas.ImageData,
    Path2D: canvas.Path2D,
  });
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdfjsRoot = dirname(
    createRequire(import.meta.url).resolve('pdfjs-dist/package.json'),
  );
  const task = getDocument({
    data: new Uint8Array(bytes),
    verbosity: 0,
    standardFontDataUrl: join(pdfjsRoot, 'standard_fonts') + '/',
  });
  const document = await task.promise;
  try {
    const pages: string[] = [];
    let ocrPages = 0;
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      let text = content.items
        .map((item) =>
          'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '',
        )
        .join('')
        .trim();
      if (!text && ocrPages < MAX_OCR_PAGES) {
        ocrPages++;
        const viewport = page.getViewport({ scale: 2 });
        const surface = canvas.createCanvas(
          Math.ceil(viewport.width),
          Math.ceil(viewport.height),
        );
        await page.render({
          canvas: surface as never,
          canvasContext: surface.getContext('2d') as never,
          viewport,
        }).promise;
        text = await recognizeText(surface.toBuffer('image/png'));
      }
      pages.push(`[Page ${number}]\n${text}`);
      page.cleanup();
    }
    return pages.join('\n\n');
  } finally {
    // pdf.js 6 removed PDFDocumentProxy.destroy(); the loading task owns teardown.
    await task.destroy();
  }
}
