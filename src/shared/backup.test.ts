import { describe, expect, it } from 'vitest';
import {
  backupSchema,
  compactBackup,
  expandBackup,
  type ExpandedBackup,
} from './backup.js';

function fixture(): ExpandedBackup {
  return {
    format: 'betterchat.backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    projects: [],
    conversations: [
      {
        id: crypto.randomUUID(),
        revision: 0,
        run: null,
        messages: Array.from({ length: 2 }, () => ({
          id: crypto.randomUUID(),
          role: 'assistant',
          text: 'answer',
          evidence: {
            documentSources: { query: '', sources: [], limited: false },
          },
        })),
      },
    ],
  };
}
describe('compact account backups', () => {
  it('deduplicates stably and preserves legacy imports', () => {
    const source = fixture();
    expect(backupSchema.parse(source)).toEqual(source);
    const compact = compactBackup(source);
    expect(compact.version).toBe(2);
    expect(compact.evidence).toHaveLength(1);
    expect(
      compact.conversations[0]!.messages.map((m) => m.evidenceRef),
    ).toEqual([0, 0]);
    expect(expandBackup(compact)).toEqual(source);
  });
  it('exports repeated evidence beyond the legacy wire cap', () => {
    const source = fixture();
    const evidence = {
      mcpContext: {
        executionId: crypto.randomUUID(),
        connectionName: 'test',
        kind: 'tool' as const,
        name: 'tool',
        text: 'x'.repeat(16000),
        limited: false,
      },
    };
    source.conversations = Array.from({ length: 20 }, () => ({
      id: crypto.randomUUID(),
      revision: 0,
      run: null,
      messages: Array.from({ length: 41 }, () => ({
        id: crypto.randomUUID(),
        role: 'assistant' as const,
        text: '',
        evidence,
      })),
    }));
    expect(backupSchema.safeParse(source).success).toBe(false);
    const compact = compactBackup(source);
    expect(compact.evidence).toHaveLength(1);
    expect(expandBackup(compact)).toEqual(source);
  });
  it('rejects UTF-8 expansion bombs while the compact wire is small', () => {
    const compact = compactBackup(fixture());
    const conversation = compact.conversations[0]!;
    compact.conversations = Array.from({ length: 20 }, () => ({
      ...conversation,
      id: crypto.randomUUID(),
      messages: Array.from({ length: 41 }, () => ({
        id: crypto.randomUUID(),
        role: 'assistant' as const,
        text: '',
        evidenceRef: 0,
      })),
    }));
    compact.evidence[0] = {
      mcpContext: {
        executionId: crypto.randomUUID(),
        connectionName: 'test',
        kind: 'tool',
        name: 'tool',
        text: '界'.repeat(16000),
        limited: false,
      },
      documentSources: {
        query: '',
        limited: false,
        sources: Array.from({ length: 8 }, () => ({
          documentId: crypto.randomUUID(),
          name: 'source.txt',
          sha256: 'a'.repeat(64),
          startLine: 1,
          endLine: 1,
          text: '界'.repeat(1800),
        })),
      },
    };
    expect(JSON.stringify(compact).length).toBeLessThan(8_000_000);
    expect(backupSchema.safeParse(compact).success).toBe(false);
    expect(() => expandBackup(compact)).toThrow('64 MB');
  });
  it.each([-1, 0.5, 1, NaN])('rejects invalid reference %s', (ref) => {
    const compact = compactBackup(fixture());
    compact.conversations[0]!.messages[0]!.evidenceRef = ref;
    expect(backupSchema.safeParse(compact).success).toBe(false);
  });
  it('rejects missing tables, unused entries, malformed evidence, user refs and mixed representations', () => {
    const compact = compactBackup(fixture());
    const message = compact.conversations[0]!.messages[0]!;
    for (const evidence of [undefined, [], [null], [...compact.evidence, {}]])
      expect(backupSchema.safeParse({ ...compact, evidence }).success).toBe(
        false,
      );
    message.role = 'user';
    expect(backupSchema.safeParse(compact).success).toBe(false);
    message.role = 'assistant';
    Object.assign(message, { evidence: {} });
    expect(backupSchema.safeParse(compact).success).toBe(false);
    const legacy = fixture();
    Object.assign(legacy.conversations[0]!.messages[0]!, { evidenceRef: 0 });
    expect(backupSchema.safeParse(legacy).success).toBe(false);
  });
});
