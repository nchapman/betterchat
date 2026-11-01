import { imageSourcesSchema } from './images.js';
import { z } from 'zod';
import { webContextSchema } from './web-search.js';
import { documentContextSchema } from './documents.js';
import { mcpContextSchema } from './mcp.js';

export const messageEvidenceSchema = z.object({
  webSources: webContextSchema.optional(),
  documentSources: documentContextSchema.optional(),
  imageSources: imageSourcesSchema.optional(),
  mcpContext: mcpContextSchema.optional(),
});
export type MessageEvidence = z.infer<typeof messageEvidenceSchema>;

// Copy only supplied sources, never infer provenance from current selections.
export function copyMessageEvidence(
  snapshot?: MessageEvidence,
): MessageEvidence | undefined {
  const evidence: MessageEvidence = {
    ...(snapshot?.imageSources?.length
      ? { imageSources: snapshot.imageSources }
      : {}),
    ...(snapshot?.webSources?.sources.length
      ? { webSources: snapshot.webSources }
      : {}),
    ...(snapshot?.documentSources?.sources.length
      ? { documentSources: snapshot.documentSources }
      : {}),
    ...(snapshot?.mcpContext ? { mcpContext: snapshot.mcpContext } : {}),
  };
  return Object.keys(evidence).length ? structuredClone(evidence) : undefined;
}
