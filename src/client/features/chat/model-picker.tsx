import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { modelIdSchema, type ModelCatalog } from '../../../shared/models';
import {
  createModelPreferences,
  modelPreferencesEvent,
  type ModelPreferenceScope,
} from '../../platform/model-preferences';
import { restoreDialogFocus } from '../../platform/dialog';
import { filterModels } from './model-picker-helpers';
import './model-picker.css';

const noModels: ModelCatalog['models'] = [];

// The parent keys this component by preference scope, preventing stale provider state.
export function ModelPicker({
  scope,
  model,
  onChange,
  catalog,
  disabled,
}: {
  scope: ModelPreferenceScope | undefined;
  model: string;
  onChange: (model: string) => void;
  catalog: ModelCatalog | undefined;
  disabled: boolean;
}) {
  const uid = useId();
  const [preferences] = useState(() => createModelPreferences(scope));
  const [saved, setSaved] = useState(() => preferences.read());
  const [query, setQuery] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const refresh = () => setSaved(preferences.read());
    window.addEventListener(modelPreferencesEvent, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(modelPreferencesEvent, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [preferences]);
  const parsedModel = modelIdSchema.safeParse(model);
  const currentId = parsedModel.success ? parsedModel.data : undefined;
  const models = catalog?.models ?? noModels;
  const byId = useMemo(
    () => new Map(models.map((item) => [item.id, item])),
    [models],
  );
  const { results, count } = useMemo(
    () => filterModels(models, query),
    [models, query],
  );
  function close() {
    dialog.current?.close();
  }
  function select(id: string) {
    if (disabled) return;
    onChange(id);
    setSaved(preferences.change('recent', id));
    close();
  }
  function label(id: string) {
    const item = byId.get(id);
    return item
      ? item.name === id
        ? id
        : `${item.name} — ${id}`
      : `${id} — Not in current catalog (manual ID)`;
  }
  return (
    <>
      <label htmlFor={`${uid}-input`}>Model</label>
      <input
        id={`${uid}-input`}
        list={`${uid}-options`}
        value={model}
        maxLength={200}
        disabled={disabled}
        placeholder="Server default or manual model ID"
        onChange={(event) => onChange(event.target.value)}
      />
      <datalist id={`${uid}-options`}>
        {models.slice(0, 200).map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </datalist>
      <div className="chat-actions">
        <button
          ref={trigger}
          type="button"
          className="text-button"
          disabled={disabled}
          onClick={() => {
            setSaved(preferences.read());
            setQuery('');
            dialog.current?.showModal();
          }}
        >
          Browse models
        </button>
        <button
          type="button"
          className="text-button"
          disabled={
            disabled ||
            !currentId ||
            (!saved.value.favorites.includes(currentId ?? '') &&
              saved.value.favorites.length >= 20)
          }
          onClick={() => {
            if (currentId) setSaved(preferences.change('favorite', currentId));
          }}
        >
          {saved.value.favorites.includes(currentId ?? '')
            ? 'Unfavorite current model'
            : 'Favorite current model'}
        </button>
      </div>
      {saved.warning && (
        <p role="status" className="field-help">
          {saved.warning}
        </p>
      )}
      <dialog
        className="model-browser"
        ref={dialog}
        aria-labelledby={`${uid}-heading`}
        onClose={() => restoreDialogFocus(dialog.current, trigger.current)}
      >
        <header className="dialog-header">
          <h2 id={`${uid}-heading`}>Choose a model</h2>
          <button type="button" aria-label="Close model picker" onClick={close}>
            Close
          </button>
        </header>
        <details className="settings-disclosure">
          <summary>Storage & manual model IDs</summary>
          <p className="field-help">
            {scope
              ? 'Model IDs and picker selections are saved in this browser for this server, account, and connection.'
              : 'Model preferences are kept only for this picker session.'}{' '}
            They are not encrypted or included in account backups. No prompts or
            credentials are stored here. Close to enter any manual ID in Model;
            blank uses the default.
          </p>
        </details>
        {saved.warning && (
          <p role="status" className="field-help">
            {saved.warning}
          </p>
        )}
        <label htmlFor={`${uid}-filter`}>Filter models</label>
        <input
          autoFocus
          id={`${uid}-filter`}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <p className="field-help">
          {count} matching models of {models.length}. Showing {results.length};
          limit 50. Search names or exact endpoint IDs across the entire
          catalog.
        </p>
        {saved.value.favorites.length > 0 && (
          <section aria-label="Favorite models">
            <h3>Favorites ({saved.value.favorites.length}/20)</h3>
            <ul>
              {saved.value.favorites.map((id) => (
                <li key={id}>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => select(id)}
                  >
                    {label(id)}
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label={`Unfavorite ${id}`}
                    onClick={() => setSaved(preferences.change('favorite', id))}
                  >
                    Unfavorite
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {saved.value.recents.length > 0 && (
          <section aria-label="Recent model selections">
            <h3>Recent selections ({saved.value.recents.length}/10)</h3>
            <ul>
              {saved.value.recents.map((id) => (
                <li key={id}>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => select(id)}
                  >
                    {label(id)}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section aria-label="Catalog results">
          <h3>Catalog results</h3>
          <ul>
            {results.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => select(item.id)}
                >
                  {label(item.id)}
                </button>
              </li>
            ))}
          </ul>
        </section>
      </dialog>
    </>
  );
}
