import { expect, it } from 'vitest';
import { extractDocument } from './document-extractor.js';
it('rejects unsupported formats', async () => {
  await expect(
    extractDocument('a.txt', new Uint8Array(), new AbortController().signal),
  ).rejects.toThrow();
});

import {
  documentFixturePdf,
  documentFixtureZip,
  richDocumentFixtures,
} from '../../../tests/fixtures/rich-documents.js';
const main = {
  name: 'word/document.xml',
  text: '<document><t>hello</t></document>',
};
const noText =
  'No supported document text; English OCR found no meaningful text, or the document contains unsupported content.';
const extract = (name: string, bytes: Uint8Array) =>
  extractDocument(name, bytes, new AbortController().signal);
for (const fixture of richDocumentFixtures()) {
  it(`extracts real ${fixture.name}`, async () => {
    const result = await extract(fixture.name, fixture.bytes);
    expect(result.content).toContain(fixture.text);
    if (fixture.name.endsWith('.pdf'))
      expect(result.content).toContain('Page 1');
    if (fixture.name.endsWith('.xlsx')) {
      expect(result.content).toContain('Sheet: Mission budget');
      expect(result.content).toContain('Row 1:');
      expect(result.content).toContain('[cached formula value] 108');
    }
  });
}
it('extracts shared strings beside a chart sheet and labels omitted chart content', async () => {
  const bytes = documentFixtureZip([
    {
      name: 'xl/workbook.xml',
      text: '<workbook xmlns:r="urn:relationships"><sheets><sheet name="Numbers" r:id="data"/><sheet name="Chart" r:id="chart"/></sheets></workbook>',
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      text: '<Relationships><Relationship Id="data" Type="urn:office/worksheet" Target="worksheets/data.xml"/><Relationship Id="chart" Type="urn:office/chartsheet" Target="chartsheets/chart.xml"/></Relationships>',
    },
    {
      name: 'xl/sharedStrings.xml',
      text: '<sst><si><r><t>Budget </t></r><r><t>🪐 108</t></r></si></sst>',
    },
    {
      name: 'xl/worksheets/data.xml',
      text: '<worksheet><sheetData><row r="7"><c r="B7" t="s"><v>0</v></c></row></sheetData></worksheet>',
    },
    {
      name: 'xl/chartsheets/chart.xml',
      text: '<chartsheet><drawing/></chartsheet>',
    },
  ]);
  const { content } = await extract('mixed.xlsx', bytes);
  expect(content).toContain('Row 7: B7=Budget 🪐 108;');
  expect(content).toContain(
    'Sheet: Chart [non-worksheet content not extracted]',
  );
});
it('rejects malformed inputs and recovers after child failure', async () => {
  for (const ext of ['pdf', 'docx', 'xlsx'])
    await expect(
      extract(`bad.${ext}`, Buffer.from('broken')),
    ).rejects.toThrow();
  const fixture = richDocumentFixtures()[0]!;
  expect((await extract(fixture.name, fixture.bytes)).content).toContain(
    'LANTERN',
  );
});
it('fails instead of silently omitting an oversized image beside recognizable PDF content', async () => {
  const jpeg = ocrDocumentFixtures().find((file) =>
    file.name.endsWith('.jpg'),
  )!.bytes;
  for (const position of ['before', 'after'] as const) {
    await expect(
      extract('oversized.pdf', scannedPdf(jpeg, 2, position)),
    ).rejects.toThrow('Document could not be parsed');
  }
}, 60_000);

it('preserves readable PDF pages and explicitly labels pages without recognizable English text', async () => {
  const jpeg = ocrDocumentFixtures()[1]!.bytes;
  const { content } = await extract(
    'with-blank.pdf',
    scannedPdf(jpeg, 2, false, true),
  );
  expect(content).toContain('Mission Polaris budget 125 code MAPLE');
  expect(content).toContain(
    'Page 2\n[OCR: no meaningful English text found; inspect the original page]',
  );
}, 60_000);

it('rejects blank PDF after OCR', async () => {
  await expect(extract('empty.pdf', documentFixturePdf(''))).rejects.toThrow(
    noText,
  );
}, 60_000);
it('enforces input bounds', async () => {
  await expect(extract('large.pdf', new Uint8Array(2_000_001))).rejects.toThrow(
    '2,000,000',
  );
});
for (const [label, entries] of [
  ['traversal', [{ name: '../word/document.xml', text: '<x/>' }]],
  ['duplicate', [main, main]],
  [
    'XML bomb',
    [{ name: 'unused.xml', text: '<x>' + 'x'.repeat(2_000_001) + '</x>' }],
  ],
  ['total expansion', [{ name: 'media.bin', text: 'x'.repeat(8_000_001) }]],
  [
    'entity',
    [
      {
        name: 'unused.rels',
        text: '<!DOCTYPE x [<!ENTITY secret SYSTEM "file:///etc/passwd">]><x>&secret;</x>',
      },
    ],
  ],
  [
    'depth',
    [
      {
        name: 'unused.xml',
        text: '<x>'.repeat(129) + '</x>'.repeat(129),
      },
    ],
  ],
  [
    'output',
    [
      {
        name: 'word/document.xml',
        text: `<document><p><t>${'x'.repeat(128_001)}</t></p></document>`,
      },
    ],
  ],
] as const) {
  it(`rejects ${label}`, async () => {
    await expect(
      extract(
        'unsafe.docx',
        documentFixtureZip(
          entries.some((entry) => entry.name === main.name)
            ? [...entries]
            : [main, ...entries],
        ),
      ),
    ).rejects.toThrow();
  });
}
it('cancels before and during child startup, then recovers', async () => {
  const fixture = richDocumentFixtures()[0]!;
  const controller = new AbortController();
  controller.abort();
  await expect(
    extractDocument(fixture.name, fixture.bytes, controller.signal),
  ).rejects.toThrow('cancelled');
  const running = new AbortController();
  const promise = extractDocument(fixture.name, fixture.bytes, running.signal);
  running.abort();
  await expect(promise).rejects.toThrow('cancelled');
  expect((await extract(fixture.name, fixture.bytes)).content).toContain(
    'LANTERN',
  );
});
it('rejects excessive ZIP members and encrypted ZIP flags', async () => {
  await expect(
    extract(
      'many.docx',
      documentFixtureZip([
        main,
        ...Array.from({ length: 1001 }, (_, i) => ({
          name: `part${i}.bin`,
          text: '',
        })),
      ]),
    ),
  ).rejects.toThrow();
  const encrypted = documentFixtureZip([
    { name: 'word/document.xml', text: '<document><t>secret</t></document>' },
  ]);
  encrypted.writeUInt16LE(1, 6);
  const central = encrypted.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  encrypted.writeUInt16LE(1, central + 8);
  await expect(extract('encrypted.docx', encrypted)).rejects.toThrow();
});

it('reports chart-only workbooks as unsupported text', async () => {
  await expect(
    extract(
      'chart.xlsx',
      documentFixtureZip([
        {
          name: 'xl/workbook.xml',
          text: '<workbook xmlns:r="urn:r"><sheets><sheet name="Chart" r:id="chart"/></sheets></workbook>',
        },
        {
          name: 'xl/_rels/workbook.xml.rels',
          text: '<Relationships><Relationship Id="chart" Type="urn:office/chartsheet" Target="chartsheets/chart.xml"/></Relationships>',
        },
        { name: 'xl/chartsheets/chart.xml', text: '<chartsheet/>' },
      ]),
    ),
  ).rejects.toThrow(noText);
});

it('ignores external hyperlinks and workbook links without making HTTP requests', async () => {
  const { createServer } = await import('node:http');
  let requests = 0;
  const server = createServer((_request, response) => {
    requests++;
    response.end('external');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing address');
    const target = `http://127.0.0.1:${address.port}/external`;
    const links = `<Relationship Id="link" Type="urn:office/hyperlink" TargetMode="External" Target="${target}"/><Relationship Id="book" Type="urn:office/externalLink" TargetMode="External" Target="${target}"/><Relationship Id="scheme" Type="urn:office/worksheet" Target="${target}"/><Relationship Id="backslash" Type="urn:office/worksheet" Target="\\host\\file"/><Relationship Id="protocol" Type="urn:office/worksheet" Target="//127.0.0.1:${address.port}/external"/>`;
    expect(
      (
        await extract(
          'links.docx',
          documentFixtureZip([
            main,
            {
              name: 'word/_rels/document.xml.rels',
              text: `<Relationships>${links}</Relationships>`,
            },
          ]),
        )
      ).content,
    ).toContain('hello');
    expect(
      (
        await extract(
          'links.xlsx',
          documentFixtureZip([
            {
              name: 'xl/workbook.xml',
              text: '<workbook xmlns:r="urn:r"><sheets><sheet name="Data" r:id="data"/></sheets></workbook>',
            },
            {
              name: 'xl/_rels/workbook.xml.rels',
              text: `<Relationships><Relationship Id="data" Type="urn:office/worksheet" Target="worksheets/data.xml"/>${links}</Relationships>`,
            },
            {
              name: 'xl/worksheets/data.xml',
              text: '<worksheet><sheetData><row><c t="inlineStr"><is><t>hello</t></is></c></row></sheetData></worksheet>',
            },
            {
              name: 'xl/worksheets/_rels/data.xml.rels',
              text: `<Relationships>${links}</Relationships>`,
            },
          ]),
        )
      ).content,
    ).toContain('hello');
    expect(requests).toBe(0);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

it('still rejects DTDs in unused relationship XML beside valid text', async () => {
  await expect(
    extract(
      'entity.docx',
      documentFixtureZip([
        main,
        {
          name: 'word/_rels/document.xml.rels',
          text: '<!DOCTYPE Relationships [<!ENTITY secret SYSTEM "http://127.0.0.1/secret">]><Relationships><Relationship TargetMode="External" Target="https://example.com"/></Relationships>',
        },
      ]),
    ),
  ).rejects.toThrow('Document could not be parsed');
});

import { ocrDocumentFixtures } from '../../../tests/fixtures/ocr-documents.js';
for (const fixture of ocrDocumentFixtures()) {
  it(`offline English OCR: ${fixture.name}`, async () => {
    const { content } = await extract(fixture.name, fixture.bytes);
    expect(content).toContain('English machine extraction; may be inaccurate');
    expect(content.replace(/\s+/g, ' ')).toContain(fixture.text);
  }, 60_000);
}
it('cancels OCR and successfully extracts a subsequent image', async () => {
  const fixture = ocrDocumentFixtures()[0]!;
  const controller = new AbortController();
  const pending = extractDocument(
    fixture.name,
    fixture.bytes,
    controller.signal,
  );
  setTimeout(() => controller.abort(), 50);
  await expect(pending).rejects.toThrow('cancelled');
  expect((await extract(fixture.name, fixture.bytes)).content).toContain(
    'Polaris',
  );
}, 60_000);
it('rejects malformed and mismatched image signatures and oversized headers before decode', async () => {
  await expect(extract('bad.png', Buffer.from('broken'))).rejects.toThrow();
  const fixture = ocrDocumentFixtures().find((f) => f.name.endsWith('.png'))!;
  await expect(extract('wrong.jpg', fixture.bytes)).rejects.toThrow();
  const huge = Buffer.from(fixture.bytes);
  huge.writeUInt32BE(100_000, 16);
  await expect(extract('huge.png', huge)).rejects.toThrow();
});

it('accepts the .jpeg extension for the same JPEG original', async () => {
  const fixture = ocrDocumentFixtures()[1]!;
  expect((await extract('polaris.jpeg', fixture.bytes)).content).toContain(
    fixture.text,
  );
}, 60_000);

import { scannedPdf } from '../../../tests/fixtures/ocr-documents.js';
it('fails the entire PDF rather than silently omitting scanned pages beyond ten', async () => {
  const jpeg = ocrDocumentFixtures().find((f) =>
    f.name.endsWith('.jpg'),
  )!.bytes;
  await expect(extract('eleven.pdf', scannedPdf(jpeg, 11))).rejects.toThrow(
    'Document could not be parsed',
  );
}, 60_000);
