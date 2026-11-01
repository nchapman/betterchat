import { describe, expect, it, vi } from 'vitest';
import { ChatStore } from './chat-store';
import { ChatApiError, createChatClient } from '../../api/chat';
import { createDraftPersistence } from '../../platform/drafts';
import type { ChatCommand, Conversation } from '../../../shared/chat';

const initial: Conversation = {
  id: '29a1f508-2caf-4948-a4ab-18e09adcc640',
  revision: 0,
  messages: [],
  run: null,
};
function setup() {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      values.delete(key);
    }),
  };
  const persistence = createDraftPersistence(
    {
      serverUrl: 'https://example.test',
      serverId: 's',
      accountId: 'a',
      conversationId: initial.id,
    },
    () => storage,
  );
  const client = {
    ...createChatClient('https://example.test', 'test-token'),
    get: vi.fn(async () => initial),
    command: vi.fn<
      (
        id: string,
        command: ChatCommand,
        signal: AbortSignal,
      ) => Promise<Conversation>
    >(async () => ({ ...initial, revision: 1 })),
  };
  const store = new ChatStore(client, initial, persistence);
  return { store, client, persistence, storage };
}
describe('durable chat state', () => {
  it('allows explicit dismissal after a rejected retry without sending or erasing newer drafts', async () => {
    const { store, client, persistence } = setup();
    await store.connect();
    client.command
      .mockRejectedValueOnce(new Error('lost'))
      .mockRejectedValueOnce(new ChatApiError(409, 'Changed'));
    await store.submit('send', 'uncertain');
    store.setDraft('new unsent text');
    await store.retrySubmission();
    expect(store.getSnapshot().pending).not.toBeNull();
    store.dismissSubmission();
    expect(client.command).toHaveBeenCalledTimes(2);
    expect(
      new ChatStore(client, initial, persistence).getSnapshot(),
    ).toMatchObject({ pending: null, draft: 'new unsent text' });
  });
  it('does not resurrect deleted drafts from late composer disposal notifications', () => {
    const { store, persistence } = setup();
    store.setDraft('discarded');
    store.close();
    persistence.clear();
    store.setDraft('discarded');
    store.setEdit({ text: 'edit', originalText: 'old', messageId: 'm' });
    expect(persistence.read()).toBeNull();
  });
  it('shows read failures and preserves stored work on close', () => {
    const { client, persistence } = setup();
    persistence.write({ draft: 'saved', edit: null, pending: null });
    const store = new ChatStore(client, initial, {
      ...persistence,
      read() {
        throw new Error('denied');
      },
    });
    expect(store.getSnapshot().draftError).toBeTruthy();
    store.close();
    expect(persistence.read()?.draft).toBe('saved');
  });
  it('recovers lost-response pending, connects without retry and explicitly retries identical payload', async () => {
    const { store, client, persistence } = setup();
    await store.connect();
    store.setDraft(' hello ');
    client.command.mockRejectedValueOnce(new Error('lost response'));
    expect(await store.submit('send', ' hello ')).toBe(false);
    const command = client.command.mock.calls[0]![1];
    store.close();
    const recovered = new ChatStore(client, initial, persistence);
    expect(recovered.getSnapshot()).toMatchObject({
      draft: ' hello ',
      pending: command,
      busy: false,
    });
    await recovered.connect();
    expect(client.command).toHaveBeenCalledTimes(1);
    expect(await recovered.submit('send', 'duplicate')).toBe(false);
    expect(await recovered.retrySubmission()).toBe(true);
    expect(client.command.mock.calls[1]![1]).toEqual(command);
    expect(persistence.read()?.pending ?? null).toBeNull();
  });
  it('fails closed before dispatch, retaining draft and edit for explicit retry', async () => {
    const { store, client, persistence, storage } = setup();
    await store.connect();
    store.setDraft('new draft');
    const edit = { text: 'edited', messageId: 'm', originalText: 'original' };
    store.setEdit(edit);
    storage.setItem.mockImplementationOnce(() => {
      throw new Error('quota');
    });
    expect(await store.submit('edit', edit.text)).toBe(false);
    expect(client.command).not.toHaveBeenCalled();
    expect(store.getSnapshot()).toMatchObject({
      draft: 'new draft',
      edit,
      pending: null,
      busy: false,
    });
    expect(store.getSnapshot().draftError).toBeTruthy();
    expect(
      new ChatStore(client, initial, persistence).getSnapshot().edit,
    ).toEqual(edit);
    expect(await store.submit('edit', edit.text)).toBe(true);
  });
  it('retains composer on confirmed rejection', async () => {
    const { store, client, persistence } = setup();
    await store.connect();
    store.setDraft('retain');
    client.command.mockRejectedValueOnce(new ChatApiError(409, 'rejected'));
    expect(await store.submit('send', 'retain')).toBe(false);
    expect(store.getSnapshot()).toMatchObject({
      draft: 'retain',
      pending: null,
    });
    expect(persistence.read()?.draft).toBe('retain');
  });
  it('never overwrites a new composer draft when an acknowledgement arrives', async () => {
    const { store, client, persistence } = setup();
    await store.connect();
    store.setDraft('first');
    let resolve!: (value: Conversation) => void;
    client.command.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const sending = store.submit('send', 'first');
    store.setDraft('next');
    resolve({ ...initial, revision: 1 });
    await sending;
    expect(persistence.read()).toMatchObject({ draft: 'next', pending: null });
  });
  it('keeps acknowledged pending retryable if durable clearing fails', async () => {
    const { store, client, persistence, storage } = setup();
    await store.connect();
    storage.removeItem.mockImplementationOnce(() => {
      throw new Error('denied');
    });
    await store.submit('send', 'hello');
    expect(store.getSnapshot().draftError).toBeTruthy();
    expect(store.getSnapshot().pending).toEqual(persistence.read()?.pending);
    const command = store.getSnapshot().pending;
    await store.retrySubmission();
    expect(client.command.mock.calls[1]![1]).toEqual(command);
  });
});
