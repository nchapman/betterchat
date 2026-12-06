import { useState, type FormEvent } from 'react';
import type {
  Model,
  ModelRef,
  Provider,
  WebSearchSettings,
} from '../../shared/api';
import { api } from '../api/client';
import {
  keys,
  useApiMutation,
  useModels,
  useProviders,
  useWebSearchSettings,
} from '../api/queries';
import { ModelPicker } from '../chat/model-picker';
import { Field, FormStatus } from '../ui/form';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { formValues } from '../lib/form-values';

export function ModelsSettings() {
  return (
    <>
      <Providers />
      <DefaultModel />
      <ModelCapabilities />
      <WebSearch />
    </>
  );
}

function Providers() {
  const providers = useProviders().data ?? [];
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <section className="settings-section">
      <h2>Providers</h2>
      <p className="muted">
        Any OpenAI-compatible API: OpenAI, OpenRouter, Ollama, LM Studio, vLLM…
      </p>
      <ul className="item-list">
        {providers.map((provider) =>
          editing === provider.id ? (
            <li key={provider.id} className="editing">
              <ProviderForm
                provider={provider}
                onDone={() => setEditing(null)}
              />
            </li>
          ) : (
            <li key={provider.id}>
              <span className="truncate">
                <strong>{provider.name}</strong>{' '}
                <span className="muted">{provider.baseUrl}</span>
              </span>
              <button
                type="button"
                className="button"
                onClick={() => setEditing(provider.id)}
              >
                Edit
              </button>
            </li>
          ),
        )}
      </ul>
      {editing === 'new' ? (
        <ProviderForm onDone={() => setEditing(null)} />
      ) : (
        <button
          type="button"
          className="button"
          onClick={() => setEditing('new')}
        >
          Add provider
        </button>
      )}
    </section>
  );
}

function ProviderForm({
  provider,
  onDone,
}: {
  provider?: Provider;
  onDone: () => void;
}) {
  const invalidate = [keys.providers, keys.models];
  const save = useApiMutation(
    (input: Record<string, string | undefined>) =>
      provider
        ? api(`/providers/${provider.id}`, { method: 'PATCH', json: input })
        : api('/providers', { method: 'POST', json: input }),
    invalidate,
  );
  const remove = useApiMutation(
    () => api(`/providers/${provider!.id}`, { method: 'DELETE' }),
    invalidate,
  );
  const [confirming, setConfirming] = useState(false);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { name, baseUrl, apiKey } = formValues(event.currentTarget);
    // A blank key field on edit keeps the stored key.
    save.mutate(
      { name, baseUrl, apiKey: provider && !apiKey ? undefined : apiKey },
      { onSuccess: onDone },
    );
  }

  return (
    <form className="settings-form" onSubmit={onSubmit}>
      <Field
        label="Name"
        name="name"
        defaultValue={provider?.name}
        required
        placeholder="OpenAI"
      />
      <Field
        label="Base URL"
        name="baseUrl"
        type="url"
        defaultValue={provider?.baseUrl}
        required
        placeholder="https://api.openai.com/v1"
      />
      <Field
        label="API key"
        name="apiKey"
        type="password"
        autoComplete="off"
        placeholder={
          provider?.hasApiKey
            ? 'Saved — leave blank to keep'
            : 'Optional for local servers'
        }
      />
      <FormStatus error={save.error ?? remove.error} />
      <div className="row">
        <button
          type="submit"
          className="button primary"
          disabled={save.isPending}
        >
          Save
        </button>
        <button type="button" className="button" onClick={onDone}>
          Cancel
        </button>
        {provider && (
          <button
            type="button"
            className="button danger"
            onClick={() => setConfirming(true)}
          >
            Remove
          </button>
        )}
      </div>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          remove.mutate(undefined, { onSuccess: onDone });
        }}
        title={`Remove ${provider?.name ?? ''}?`}
        description="Its models will no longer be available."
        confirmLabel="Remove"
        busy={remove.isPending}
      />
    </form>
  );
}

function DefaultModel() {
  const { data } = useModels();
  const save = useApiMutation(
    (model: ModelRef) =>
      api('/models/default', { method: 'PUT', json: { model } }),
    [keys.models],
  );
  if (!data?.models.length) return null;
  return (
    <section className="settings-section">
      <h2>Default model</h2>
      <p className="muted">
        New chats start with this model until someone picks another.
      </p>
      <div className="default-model">
        <ModelPicker
          value={data.defaultModel}
          onChange={(model) => {
            if (!save.isPending) save.mutate(model);
          }}
        />
      </div>
      <FormStatus error={save.error} />
    </section>
  );
}

function ModelCapabilities() {
  const { data } = useModels();
  const [filter, setFilter] = useState('');
  const models = (data?.models ?? []).filter((m) =>
    `${m.name} ${m.id} ${m.providerName}`
      .toLowerCase()
      .includes(filter.toLowerCase()),
  );
  return (
    <section className="settings-section">
      <h2>Models</h2>
      <p className="muted">
        Capabilities come from models.dev when known. Override them if a model
        is detected wrong.
      </p>
      {data?.errors.map((error) => (
        <p key={error.providerId} className="form-error">
          {error.providerName}: {error.message}
        </p>
      ))}
      <input
        className="input"
        type="search"
        placeholder="Filter models"
        aria-label="Filter models"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
      <table className="models-table">
        <thead>
          <tr>
            <th>Model</th>
            <th>Vision</th>
            <th>Tools</th>
            <th>Context</th>
          </tr>
        </thead>
        <tbody>
          {models.map((model) => (
            <ModelRow key={`${model.providerId}/${model.id}`} model={model} />
          ))}
        </tbody>
      </table>
    </section>
  );
}

type Overrides = {
  vision: boolean | null;
  tools: boolean | null;
  contextWindow: number | null;
};

function ModelRow({ model }: { model: Model }) {
  const save = useApiMutation(
    (overrides: Overrides) =>
      api('/models/settings', {
        method: 'PUT',
        json: { providerId: model.providerId, modelId: model.id, ...overrides },
      }),
    [keys.models],
  );
  const current: Overrides = {
    vision: model.overrides.vision ?? null,
    tools: model.overrides.tools ?? null,
    contextWindow: model.overrides.contextWindow ?? null,
  };
  const update = (change: Partial<Overrides>) =>
    save.mutate({ ...current, ...change });

  return (
    <tr>
      <td>
        <div>{model.name}</div>
        <div className="muted small">{model.providerName}</div>
      </td>
      <td>
        <CapabilitySelect
          label={`${model.name} vision`}
          value={current.vision}
          detected={model.vision}
          onChange={(vision) => update({ vision })}
        />
      </td>
      <td>
        <CapabilitySelect
          label={`${model.name} tools`}
          value={current.tools}
          detected={model.tools}
          onChange={(tools) => update({ tools })}
        />
      </td>
      <td>
        <input
          className="input narrow"
          type="number"
          min={512}
          aria-label={`${model.name} context window`}
          placeholder={String(model.contextWindow)}
          defaultValue={current.contextWindow ?? ''}
          onBlur={(event) => {
            const value = event.target.value
              ? Number(event.target.value)
              : null;
            if (value !== current.contextWindow)
              update({ contextWindow: value });
          }}
        />
      </td>
    </tr>
  );
}

function CapabilitySelect({
  label,
  value,
  detected,
  onChange,
}: {
  label: string;
  value: boolean | null;
  detected: boolean;
  onChange: (value: boolean | null) => void;
}) {
  return (
    <select
      className="input narrow"
      aria-label={label}
      value={value === null ? 'auto' : value ? 'on' : 'off'}
      onChange={(event) =>
        onChange(
          event.target.value === 'auto' ? null : event.target.value === 'on',
        )
      }
    >
      <option value="auto">Auto ({detected ? 'on' : 'off'})</option>
      <option value="on">On</option>
      <option value="off">Off</option>
    </select>
  );
}

function WebSearch() {
  const settings = useWebSearchSettings().data;
  const save = useApiMutation(
    (input: { provider: string | null; apiKey?: string }) =>
      api<WebSearchSettings>('/settings/web-search', {
        method: 'PUT',
        json: input,
      }),
    [keys.webSearch],
  );
  if (!settings) return null;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { provider, apiKey } = formValues(event.currentTarget);
    save.mutate({ provider: provider || null, apiKey: apiKey || undefined });
  }

  return (
    <form className="settings-section settings-form" onSubmit={onSubmit}>
      <h2>Web search</h2>
      <p className="muted">
        Lets models search the web and read pages when a chat turns on Search.
      </p>
      <label className="field">
        <span className="field-label">Search provider</span>
        <select
          className="input"
          name="provider"
          defaultValue={settings.provider ?? ''}
        >
          <option value="">Off</option>
          <option value="brave">Brave Search</option>
          <option value="parallel">Parallel</option>
        </select>
      </label>
      <Field
        label="API key"
        name="apiKey"
        type="password"
        autoComplete="off"
        placeholder={settings.hasApiKey ? 'Saved — leave blank to keep' : ''}
      />
      <FormStatus error={save.error} success={save.isSuccess && 'Saved.'} />
      <div>
        <button
          type="submit"
          className="button primary"
          disabled={save.isPending}
        >
          Save
        </button>
      </div>
    </form>
  );
}
