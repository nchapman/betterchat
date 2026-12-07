import { useState, type FormEvent } from 'react';
import type { Model, ModelRef, Provider } from '../../shared/api';
import { api } from '../api/client';
import { keys, useApiMutation, useModels, useProviders } from '../api/queries';
import { ModelPicker } from '../chat/model-picker';
import { Field, FormStatus, SelectField } from '../ui/form';
import { Button } from '../ui/button';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { formValues } from '../lib/form-values';

export function ModelsSettings() {
  return (
    <>
      <Providers />
      <DefaultModel />
      <ModelCapabilities />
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
      <ul className="item-list min-w-0">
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
              <Button
                variant="secondary"
                aria-label={`Edit ${provider.name}`}
                onClick={() => setEditing(provider.id)}
              >
                Edit
              </Button>
            </li>
          ),
        )}
      </ul>
      {editing === 'new' ? (
        <ProviderForm onDone={() => setEditing(null)} />
      ) : (
        <Button variant="secondary" onClick={() => setEditing('new')}>
          Add provider
        </Button>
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
        <Button type="submit" disabled={save.isPending}>
          Save
        </Button>
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
        {provider && (
          <Button variant="destructive" onClick={() => setConfirming(true)}>
            Remove
          </Button>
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
        <p key={error.providerId} className="form-error wrap-anywhere">
          {error.providerName}: {error.message}
        </p>
      ))}
      <Field
        label="Filter models"
        type="search"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
      <table className="models-table" aria-label="Model capabilities">
        <thead>
          <tr>
            <th scope="col">Model</th>
            <th scope="col">Vision</th>
            <th scope="col">Tools</th>
            <th scope="col">Context window</th>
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
  const [invalidContext, setInvalidContext] = useState(false);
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
          label="Vision"
          modelName={`${model.name} (${model.providerName})`}
          disabled={save.isPending}
          value={current.vision}
          detected={model.vision}
          onChange={(vision) => update({ vision })}
        />
      </td>
      <td>
        <CapabilitySelect
          label="Tools"
          modelName={`${model.name} (${model.providerName})`}
          disabled={save.isPending}
          value={current.tools}
          detected={model.tools}
          onChange={(tools) => update({ tools })}
        />
      </td>
      <td>
        <Field
          label="Context window"
          type="number"
          min={512}
          max={10_000_000}
          step={1}
          aria-label={`${model.name} (${model.providerName}) Context window`}
          aria-invalid={invalidContext || undefined}
          hint={
            invalidContext && (
              <span className="form-error" role="alert">
                Enter a whole number from 512 to 10,000,000, or leave blank for
                auto.
              </span>
            )
          }
          onChange={(event) => {
            if (event.currentTarget.validity.valid) setInvalidContext(false);
          }}
          placeholder={String(model.contextWindow)}
          defaultValue={current.contextWindow ?? ''}
          onBlur={(event) => {
            const input = event.currentTarget;
            setInvalidContext(!input.validity.valid);
            if (!input.validity.valid) return;
            const value = input.value === '' ? null : input.valueAsNumber;
            if (value !== current.contextWindow)
              update({ contextWindow: value });
          }}
        />
        <FormStatus error={save.error} />
      </td>
    </tr>
  );
}

function CapabilitySelect({
  label,
  modelName,
  disabled,
  value,
  detected,
  onChange,
}: {
  label: string;
  modelName: string;
  disabled: boolean;
  value: boolean | null;
  detected: boolean;
  onChange: (value: boolean | null) => void;
}) {
  return (
    <SelectField
      label={label}
      aria-label={`${modelName} ${label}`}
      disabled={disabled}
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
    </SelectField>
  );
}
