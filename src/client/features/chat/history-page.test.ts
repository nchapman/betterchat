import { describe, expect, it } from 'vitest';
import type { Conversation } from '../../../shared/chat';
import { overlayHistory, summarize } from './history-page';

const snapshot: Conversation = {
  id: '29a1f508-2caf-4948-a4ab-18e09adcc640',
  revision: 2,
  messages: [],
  run: null,
};
describe('history snapshot overlay', () => {
  it('computes required titles and nullable summary fields', () => {
    expect(summarize(snapshot)).toMatchObject({
      title: 'New conversation',
      pinned: false,
      archived: false,
      projectId: null,
      runStatus: null,
    });
    expect(summarize({ ...snapshot, title: 'Custom title' }).title).toBe(
      'Custom title',
    );
  });
  it('preserves server page order, timestamps and membership with cached chats elsewhere', () => {
    const page = [summarize(snapshot, 123)];
    const updated = { ...snapshot, revision: 3, title: 'New title' };
    expect(
      overlayHistory(page, [updated, { ...snapshot, id: 'elsewhere' }]),
    ).toEqual([{ ...page[0], revision: 3, title: 'New title' }]);
  });
  it('does not replace newer server metadata with a stale visited snapshot', () => {
    const page = [
      summarize({ ...snapshot, revision: 4, title: 'Server title' }),
    ];
    expect(overlayHistory(page, [snapshot])).toEqual(page);
  });
});
