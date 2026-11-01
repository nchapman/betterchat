import { randomUUID } from 'node:crypto';
import type { Conversation } from '../../src/shared/chat.js';
import type { MessageEvidence } from '../../src/shared/evidence.js';

/** Maximum-count conversations with repeated, maximum-length source excerpts. */
export function evidenceHeavyConversations(): Conversation[] {
  return Array.from({ length: 20 }, (_, chat) => {
    const evidence: MessageEvidence = {
      documentSources: {
        query: `Document query ${chat}`,
        limited: true,
        sources: Array.from({ length: 8 }, (_, n) => ({
          documentId: randomUUID(),
          name: `reference-${n}.txt`,
          sha256: 'a'.repeat(64),
          startLine: 1,
          endLine: 1,
          text: 'D'.repeat(1800),
        })),
      },
      webSources: {
        id: randomUUID(),
        provider: 'parallel',
        query: `Web query ${chat}`,
        searchedAt: '2026-01-01T00:00:00.000Z',
        limited: true,
        sources: Array.from({ length: 5 }, (_, n) => ({
          id: randomUUID(),
          title: `Web reference ${n}`,
          url: `https://example.com/${n}`,
          excerpt: 'W'.repeat(1800),
          truncated: true,
        })),
      },
      mcpContext: {
        executionId: randomUUID(),
        connectionName: 'Arithmetic',
        kind: 'tool',
        name: 'sum',
        text: 'M'.repeat(16000),
        limited: true,
      },
    };
    return {
      id: randomUUID(),
      title: `Evidence-heavy chat ${chat}`,
      revision: 40,
      run: null,
      messages: Array.from({ length: 20 }, (_, turn) => [
        { id: randomUUID(), role: 'user' as const, text: `Question ${turn}` },
        {
          id: randomUUID(),
          role: 'assistant' as const,
          text: `Answer ${turn} [reference](#source-document-1)`,
          evidence: structuredClone(evidence),
        },
      ]).flat(),
    };
  });
}
