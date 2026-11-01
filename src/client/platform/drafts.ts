import { z } from 'zod';
import { chatCommandSchema, type ChatCommand } from '../../shared/chat';
import { normalizeServerUrl } from '../api/client';

export type DraftEdit = {
  text: string;
  messageId: string;
  originalText: string;
};
export type DraftData = {
  draft: string;
  edit: DraftEdit | null;
  pending: ChatCommand | null;
};
export interface DraftPersistence {
  read(): DraftData | null;
  write(data: DraftData): void;
  clear(): void;
}
const text = z.string().max(8000);
const recordSchema = z
  .object({
    version: z.literal(1),
    draft: text,
    edit: z
      .object({
        text,
        messageId: z.string().min(1).max(8000),
        originalText: text,
      })
      .strict()
      .nullable(),
    pending: chatCommandSchema.nullable(),
  })
  .strict();
const maxRecordLength = 128 * 1024;

export function createDraftPersistence(
  scope: {
    serverUrl: string;
    serverId: string;
    accountId: string;
    conversationId: string;
  },
  storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = () =>
    window.localStorage,
): DraftPersistence {
  const key = `betterchat.draft.v1${JSON.stringify([normalizeServerUrl(scope.serverUrl), scope.serverId, scope.accountId, scope.conversationId])}`;
  return {
    read() {
      const raw = storage().getItem(key);
      if (raw === null) return null;
      if (raw.length > maxRecordLength)
        throw new Error('Saved draft is too large to load safely.');
      const value: unknown = JSON.parse(raw);
      recordSchema.parse(value);
      // Validate with the shared command schema without applying its trimming
      // transform: retries must retain the exact original command payload.
      const { draft, edit, pending } = value as DraftData;
      return { draft, edit, pending };
    },
    write(data) {
      const record = {
        version: 1,
        draft: data.draft,
        edit: data.edit,
        pending: data.pending,
      };
      recordSchema.parse(record);
      const raw = JSON.stringify(record);
      if (raw.length > maxRecordLength)
        throw new Error('Draft is too large to save safely.');
      if (data.draft === '' && data.edit === null && data.pending === null)
        storage().removeItem(key);
      else storage().setItem(key, raw);
    },
    clear() {
      storage().removeItem(key);
    },
  };
}
