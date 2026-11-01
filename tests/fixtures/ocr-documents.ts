import { readFileSync } from 'node:fs';

/** JPEG-only PDF: there is deliberately no text layer to extract. */
export function scannedPdf(
  jpeg: Buffer,
  pages = 1,
  oversizedImage: 'before' | 'after' | false = false,
  blankLastPage = false,
): Buffer {
  const objects: Buffer[] = [];
  const add = (value: string | Buffer) => {
    objects.push(typeof value === 'string' ? Buffer.from(value) : value);
    return objects.length;
  };
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(
    `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, n) => `${5 + n} 0 R`).join(' ')}] /Count ${pages} >>`,
  );
  add(
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width 1600 /Height 240 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
      ),
      jpeg,
      Buffer.from('\nendstream'),
    ]),
  );
  const stream = `q 800 0 0 120 0 0 cm ${oversizedImage === 'before' ? '/Oversized Do ' : ''}/Scan Do ${oversizedImage === 'after' ? '/Oversized Do ' : ''}Q`;
  add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  for (let n = 0; n < pages; n++)
    add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 800 120] /Resources << /XObject << /Scan 3 0 R ${oversizedImage ? `/Oversized ${5 + pages} 0 R` : ''} >> >> ${blankLastPage && n === pages - 1 ? '' : `/Contents ${oversizedImage && n < pages - 1 ? 6 + pages : 4} 0 R`} >>`,
    );
  if (oversizedImage)
    add(
      Buffer.concat([
        Buffer.from(
          `<< /Type /XObject /Subtype /Image /Width 4001 /Height 1000 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
        ),
        jpeg,
        Buffer.from('\nendstream'),
      ]),
    );
  if (oversizedImage && pages > 1) {
    const normal = 'q 800 0 0 120 0 0 cm /Scan Do Q';
    add(`<< /Length ${normal.length} >>\nstream\n${normal}\nendstream`);
  }
  const parts = [Buffer.from('%PDF-1.4\n')];
  const offsets = [0];
  let size = parts[0]!.length;
  objects.forEach((object, index) => {
    offsets.push(size);
    const bytes = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`),
      object,
      Buffer.from('\nendobj\n'),
    ]);
    parts.push(bytes);
    size += bytes.length;
  });
  parts.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
        .slice(1)
        .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
        .join(
          '',
        )}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${size}\n%%EOF\n`,
    ),
  );
  return Buffer.concat(parts);
}

export function ocrDocumentFixtures(): {
  name: string;
  bytes: Buffer;
  text: string;
}[] {
  const png = readFileSync(new URL('./ocr-polaris.png', import.meta.url));
  const jpeg = readFileSync(new URL('./ocr-polaris.jpg', import.meta.url));
  const text = 'Mission Polaris budget 125 code MAPLE';
  return [
    { name: 'polaris.png', bytes: png, text },
    { name: 'polaris.jpg', bytes: jpeg, text },
    { name: 'polaris-scan.pdf', bytes: scannedPdf(jpeg), text },
  ];
}
