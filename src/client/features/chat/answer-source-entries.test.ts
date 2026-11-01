import { expect, it } from 'vitest';
import { answerSources, resolveAnswerSource } from './answer-source-entries';
import type { MessageEvidence } from '../../../shared/evidence';

const evidence: MessageEvidence = {
  documentSources: {
    query: 'budget',
    limited: true,
    sources: [
      {
        documentId: 'original',
        name: 'mission.txt',
        sha256: 'a'.repeat(64),
        startLine: 2,
        endLine: 3,
        text: 'Budget 84. <script>alert(1)</script>',
      },
    ],
  },
  webSources: {
    id: 'search',
    provider: 'parallel',
    query: 'orbit',
    searchedAt: '2026-01-01T00:00:00.000Z',
    limited: true,
    sources: [
      {
        id: 'source',
        title: 'Orbit',
        url: 'https://example.com/orbit?q=1',
        excerpt: 'One orbit.',
        truncated: true,
      },
    ],
  },
  mcpContext: {
    executionId: 'receipt',
    connectionName: 'Math',
    kind: 'tool',
    name: 'sum',
    text: '84',
    limited: false,
  },
};
it('describes frozen document, web and tool provenance without requiring live resources', () => {
  const sources = answerSources(evidence);
  expect(sources.map((source) => source.target)).toEqual([
    '#source-document-1',
    '#source-web-1',
    '#source-mcp-1',
  ]);
  expect(sources[0]!.provenance.join(' ')).toContain('may have been deleted');
  expect(sources[0]!.excerpt).toContain('<script>');
  expect(sources[1]!.provenance.join(' ')).toContain('Excerpt truncated');
  expect(sources[2]!.provenance.join(' ')).toContain('cannot execute');
  expect(answerSources(undefined)).toEqual([]);
  expect(
    answerSources({
      documentSources: { query: '', sources: [], limited: false },
    }),
  ).toEqual([]);
});
it('only associates exact in-snapshot targets or a unique original URL', () => {
  const sources = answerSources(evidence);
  expect(resolveAnswerSource('#source-document-1', sources)).toBe(sources[0]);
  expect(resolveAnswerSource('https://example.com/orbit?q=1', sources)).toBe(
    sources[1],
  );
  for (const href of [
    '#source-document-2',
    '#source-document-01',
    '#source-mcp-2',
    'https://example.com/orbit',
    'https://example.com/orbit?q=1#x',
    'https://EXAMPLE.com/orbit?q=1',
    'javascript:alert(1)',
    '/orbit',
  ])
    expect(resolveAnswerSource(href, sources)).toBeUndefined();
  expect(
    resolveAnswerSource('https://example.com/orbit?q=1', [
      ...sources,
      { ...sources[1]!, target: '#source-web-2' },
    ]),
  ).toBeUndefined();
});
it('keeps citation targets stable when import remaps original document IDs', () => {
  const imported = structuredClone(evidence);
  imported.documentSources!.sources[0]!.documentId = 'new-id';
  expect(answerSources(imported)).toEqual(answerSources(evidence));
});

it('resolves frozen image metadata without a fetchable URL or original file', () => {
  const sources = answerSources({
    imageSources: [
      {
        documentId: 'deleted',
        name: 'photo.png',
        sha256: 'a'.repeat(64),
        bytes: 1234,
        mediaType: 'image/png',
        normalized: {
          sha256: 'b'.repeat(64),
          bytes: 900,
          width: 1024,
          height: 512,
        },
      },
    ],
  });
  const source = resolveAnswerSource('#source-image-1', sources);
  expect(source?.kind).toBe('image');
  expect(source?.url).toBeUndefined();
  expect(source?.provenance).toContain('Normalized dimensions: 1024 × 512');
  expect(source?.provenance).toContain('Original bytes: 1234');
  expect(resolveAnswerSource('#source-image-2', sources)).toBeUndefined();
});

it('preserves frozen extraction type and checked URL provenance without changing old search labels', () => {
  const extraction = {
    requestedUrl: 'https://example.com/start',
    checkedUrls: ['https://example.com/start', 'https://example.com/end'],
  };
  const sources = answerSources({
    ...evidence,
    webSources: { ...evidence.webSources!, extraction },
  });
  const web = sources.find((source) => source.kind === 'web')!;
  expect(web.provenance).toContain('URL extraction excerpts (Parallel)');
  expect(web.provenance).toContain(`Requested URL: ${extraction.requestedUrl}`);
  expect(web.provenance).toContain(
    `Checked URL chain: ${extraction.checkedUrls.join(' → ')}`,
  );
  expect(
    answerSources(evidence).find((source) => source.kind === 'web')!.provenance,
  ).not.toContain('URL extraction excerpts (Parallel)');
});

it('retains the server-expanded resource URI as plain frozen provenance', () => {
  const sources = answerSources({
    mcpContext: {
      executionId: 'template-receipt',
      connectionName: 'Notes',
      kind: 'resource-template',
      name: 'notes://projects/{project}/budget',
      resourceUri: 'notes://projects/iris/budget',
      text: 'TEMPLATE_IRIS budget 137',
      limited: false,
    },
  });
  expect(sources[0]!.provenance).toContain(
    'Requested resource URI: notes://projects/iris/budget',
  );
  expect(sources[0]!.url).toBeUndefined();
  expect(
    resolveAnswerSource('notes://projects/iris/budget', sources),
  ).toBeUndefined();
});
