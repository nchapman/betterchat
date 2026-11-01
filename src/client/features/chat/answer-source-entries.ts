import type { MessageEvidence } from '../../../shared/evidence';

export type AnswerSource = {
  target: string;
  title: string;
  kind: 'document' | 'web' | 'mcp' | 'image';
  excerpt: string;
  provenance: string[];
  url?: string;
};

export function answerSources(
  evidence: MessageEvidence | undefined,
): AnswerSource[] {
  if (!evidence) return [];
  const result: AnswerSource[] = [];
  evidence.imageSources?.forEach((source, index) =>
    result.push({
      target: `#source-image-${index + 1}`,
      title: source.name,
      kind: 'image',
      excerpt: 'Metadata only. Image pixels are not stored in this snapshot.',
      provenance: [
        `Original file SHA-256: ${source.sha256}`,
        `Original bytes: ${source.bytes}`,
        `MIME: ${source.mediaType}`,
        ...(source.normalized
          ? [
              `Normalized SHA-256: ${source.normalized.sha256}`,
              `Normalized bytes: ${source.normalized.bytes}`,
              `Normalized dimensions: ${source.normalized.width} × ${source.normalized.height}`,
            ]
          : []),
        'Frozen image record; remains inspectable even if the original was deleted. No original image is fetched.',
      ],
    }),
  );
  const documents = evidence.documentSources;
  documents?.sources.forEach((source, index) =>
    result.push({
      target: `#source-document-${index + 1}`,
      title: source.name,
      kind: 'document',
      excerpt: source.text,
      provenance: [
        `Extracted lines ${source.startLine}–${source.endLine}`,
        `Original file SHA-256: ${source.sha256}`,
        `Query: ${documents.query || '(beginning of files)'}`,
        documents.limited
          ? 'Selected excerpts only; not the full files.'
          : 'All extracted chunks were included.',
        'Frozen copy, not the original file. The original may have been deleted; this panel does not check its availability.',
      ],
    }),
  );
  const web = evidence.webSources;
  web?.sources.forEach((source, index) =>
    result.push({
      target: `#source-web-${index + 1}`,
      title: source.title || source.url,
      kind: 'web',
      excerpt: source.excerpt,
      url: source.url,
      provenance: [
        ...(web.extraction
          ? [
              'URL extraction excerpts (Parallel)',
              `Requested URL: ${web.extraction.requestedUrl}`,
              `Checked URL chain: ${web.extraction.checkedUrls.join(' → ')}`,
              'Provider-processed untrusted text. Parallel independently resolves and follows redirects and may cache results; checks do not pin its fetch or guarantee fresh contents.',
            ]
          : []),
        `Provider: ${web.provider}`,
        `Query: ${web.query}`,
        `Retrieved: ${web.searchedAt}`,
        source.truncated
          ? 'Excerpt truncated.'
          : 'Provider excerpt (not necessarily the complete page).',
        ...(web.limited ? ['Result set may be incomplete.'] : []),
      ],
    }),
  );
  const mcp = evidence.mcpContext;
  if (mcp)
    result.push({
      target: '#source-mcp-1',
      title: `${mcp.connectionName}: ${mcp.name}`,
      kind: 'mcp',
      excerpt: mcp.text,
      provenance: [
        `MCP ${mcp.kind}`,
        `Execution receipt: ${mcp.executionId}`,
        ...(mcp.resourceUri
          ? [`Requested resource URI: ${mcp.resourceUri}`]
          : []),
        mcp.limited ? 'Result truncated.' : 'Saved result.',
        'Historical evidence only. The connection may no longer exist; this view cannot execute the operation.',
      ],
    });
  return result;
}

/** Only exact, unambiguous associations inside this answer's approved snapshot. */
export function resolveAnswerSource(
  href: string,
  sources: AnswerSource[],
): AnswerSource | undefined {
  const target = sources.find((source) => source.target === href);
  if (target) return target;
  const matches = sources.filter(
    (source) => source.kind === 'web' && source.url === href,
  );
  return matches.length === 1 ? matches[0] : undefined;
}
