import { describe, expect, it } from 'vitest';
import { createDraftPersistence } from './drafts';

const scope = {
  serverUrl: 'https://example.test/base/',
  serverId: 'server',
  accountId: 'account',
  conversationId: 'conversation',
};
export function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}
describe('durable drafts', () => {
  it('preserves whitespace, normalizes URL and isolates every identity component', () => {
    const storage = memoryStorage();
    const data = {
      draft: '  hello\n',
      edit: {
        text: ' edit ',
        messageId: 'message',
        originalText: '\n original ',
      },
      pending: null,
    };
    const persistence = createDraftPersistence(scope, () => storage);
    persistence.write(data);
    expect(
      createDraftPersistence(
        { ...scope, serverUrl: 'https://example.test/base///' },
        () => storage,
      ).read(),
    ).toEqual(data);
    for (const patch of [
      { serverUrl: 'https://other.test/base' },
      { serverUrl: 'https://example.test/other' },
      { serverId: 'replacement' },
      { accountId: 'other' },
      { conversationId: 'other' },
    ])
      expect(
        createDraftPersistence({ ...scope, ...patch }, () => storage).read(),
      ).toBeNull();
    persistence.write({ draft: '', edit: null, pending: null });
    expect(storage.values.size).toBe(0);
  });
  it('rejects corruption, versions and oversized records without deleting work', () => {
    const storage = memoryStorage();
    const persistence = createDraftPersistence(scope, () => storage);
    persistence.write({ draft: 'saved', edit: null, pending: null });
    const key = [...storage.values.keys()][0]!;
    for (const raw of [
      '{',
      JSON.stringify({ version: 99, draft: '', edit: null, pending: null }),
      ' '.repeat(131073),
    ]) {
      storage.setItem(key, raw);
      expect(() => persistence.read()).toThrow();
      expect(storage.getItem(key)).toBe(raw);
    }
    expect(() =>
      persistence.write({ draft: 'x'.repeat(8001), edit: null, pending: null }),
    ).toThrow();
  });
  it('validates pending commands without changing their exact payload or persisting extra secrets', () => {
    const storage = memoryStorage();
    const persistence = createDraftPersistence(scope, () => storage);
    const pending = {
      action: 'send' as const,
      text: '  hello  ',
      requestId: crypto.randomUUID(),
      revision: 0,
    };
    persistence.write({ draft: '', edit: null, pending });
    expect(persistence.read()?.pending).toEqual(pending);
    expect(() =>
      persistence.write({
        draft: '',
        edit: null,
        pending: { ...pending, requestId: 'invalid' },
      }),
    ).toThrow();
    expect(() =>
      persistence.write({
        draft: '',
        edit: null,
        pending: { ...pending, token: 'secret' } as typeof pending,
      }),
    ).toThrow();
    expect(persistence.read()?.pending).toEqual(pending);
  });
  it('propagates denied access and quota errors', () => {
    const denied = createDraftPersistence(scope, () => {
      throw new Error('denied');
    });
    expect(() => denied.read()).toThrow('denied');
    expect(() => denied.clear()).toThrow('denied');
    const storage = memoryStorage();
    storage.setItem = () => {
      throw new Error('quota');
    };
    expect(() =>
      createDraftPersistence(scope, () => storage).write({
        draft: 'keep',
        edit: null,
        pending: null,
      }),
    ).toThrow('quota');
  });
});
