import { z } from 'zod';
import { normalizeServerUrl } from '../api/client';
import { modelIdSchema } from '../../shared/models';

export type ModelPreferenceScope = {
  serverUrl: string;
  serverId: string;
  accountId: string;
  providerId: string;
};
const id = modelIdSchema;
const ids = (max: number) =>
  z
    .array(id)
    .max(max)
    .refine((a) => new Set(a).size === a.length);
const schema = z
  .object({ version: z.literal(1), favorites: ids(20), recents: ids(10) })
  .strict();
export type ModelPreferences = z.infer<typeof schema>;
export const emptyModelPreferences = (): ModelPreferences => ({
  version: 1,
  favorites: [],
  recents: [],
});
export function modelPreferenceKey(scope: ModelPreferenceScope) {
  return `betterchat.models.v1${JSON.stringify([normalizeServerUrl(scope.serverUrl), scope.serverId, scope.accountId, scope.providerId])}`;
}
export function updateModelPreferences(
  value: ModelPreferences,
  action: 'favorite' | 'recent',
  model: string,
): ModelPreferences {
  model = id.parse(model);
  if (action === 'recent')
    return {
      ...value,
      recents: [model, ...value.recents.filter((v) => v !== model)].slice(
        0,
        10,
      ),
    };
  return {
    ...value,
    favorites: value.favorites.includes(model)
      ? value.favorites.filter((v) => v !== model)
      : [...value.favorites, model].slice(0, 20),
  };
}
// Shared fallback keeps mounted chats usable even when browser storage is blocked.
const memory = new Map<string, ModelPreferences>();
const unsaved = new Map<string, string>();
const unreadable = new Set<string>();
const baseline = new Map<string, string | null>();
const storageWarning =
  'Model preferences could not be loaded or saved. Changes remain available in this tab only.';
export const modelPreferencesEvent = 'betterchat:model-preferences';
export function createModelPreferences(
  scope: ModelPreferenceScope | undefined,
  storage: () => Pick<Storage, 'getItem' | 'setItem'> = () =>
    window.localStorage,
) {
  const key = scope ? modelPreferenceKey(scope) : undefined;
  let session = emptyModelPreferences();
  let warning = scope
    ? ''
    : 'Model preferences are session-only: no account scope is available.';
  function read() {
    if (!key) return { value: session, warning };
    try {
      if (unsaved.has(key))
        return {
          value: memory.get(key) ?? emptyModelPreferences(),
          warning: unsaved.get(key)!,
        };
      const raw = storage().getItem(key);
      if (raw !== null && raw.length > 16384)
        throw new Error('Oversized record');
      const value =
        raw === null ? emptyModelPreferences() : schema.parse(JSON.parse(raw));
      memory.set(key, value);
      baseline.set(key, raw);
      unreadable.delete(key);
      warning = '';
      return { value, warning };
    } catch {
      unreadable.add(key);
      warning = storageWarning;
      return { value: memory.get(key) ?? emptyModelPreferences(), warning };
    }
  }
  return {
    read,
    change(action: 'favorite' | 'recent', model: string) {
      const value = updateModelPreferences(read().value, action, model);
      session = value;
      if (key) {
        memory.set(key, value);
        try {
          // Never overwrite data this client could not interpret. Reload after repair.
          if (unreadable.has(key))
            throw new Error('Unreadable saved preferences');
          const current = storage().getItem(key);
          if (current !== baseline.get(key)) {
            warning =
              'Saved model preferences changed in another tab. This tab’s changes remain local; reload to use the saved preferences.';
            unsaved.set(key, warning);
          } else {
            const raw = JSON.stringify(value);
            storage().setItem(key, raw);
            baseline.set(key, raw);
            unsaved.delete(key);
            warning = '';
          }
        } catch {
          unsaved.set(key, storageWarning);
          warning = storageWarning;
        }
        if (typeof window !== 'undefined')
          window.dispatchEvent(new Event(modelPreferencesEvent));
      }
      return { value, warning };
    },
  };
}
