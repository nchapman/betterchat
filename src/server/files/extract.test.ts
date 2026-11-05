import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { detectMediaType, extractText } from './extract.js';

/** Builds a one-page PDF that shows `text`. */
function pdfWithText(text: string) {
  const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

describe('extractText', () => {
  it('reads PDF text by page', async () => {
    const text = await extractText('application/pdf', pdfWithText('Hello PDF'));
    expect(text).toBe('[Page 1]\nHello PDF');
  });

  it('reads spreadsheets as tab-separated sheets', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Budget');
    sheet.addRow(['Item', 'Cost']);
    sheet.addRow(['Rent', 1200]);
    const bytes = Buffer.from(await workbook.xlsx.writeBuffer());

    const text = await extractText(detectMediaType('budget.xlsx', ''), bytes);

    expect(text).toBe('## Sheet: Budget\nItem\tCost\nRent\t1200');
  });

  it('returns null for empty text files', async () => {
    expect(await extractText('text/plain', Buffer.from('  \n'))).toBeNull();
  });
});

describe('detectMediaType', () => {
  it('prefers the extension for known formats', () => {
    expect(detectMediaType('scan.PDF', 'application/octet-stream')).toBe(
      'application/pdf',
    );
    expect(detectMediaType('notes.md', 'text/markdown')).toBe('text/markdown');
    expect(detectMediaType('script', '')).toBe('text/plain');
  });
});
