import { useRef, useState } from 'react';
import type { ModelOverride } from '../../../shared/models';

const capabilities = [
  ['imageInput', 'Image input'],
  ['toolCalling', 'Tool calling'],
  ['reasoning', 'Reasoning'],
] as const;

export function ModelOverridesFields({
  initial = [],
}: {
  initial?: ModelOverride[] | undefined;
}) {
  const nextKey = useRef(initial.length);
  const [rows, setRows] = useState(() =>
    initial.map((value, key) => ({ key, value })),
  );
  function update(key: number, patch: Partial<ModelOverride>) {
    setRows((current) =>
      current.map((row) =>
        row.key === key ? { ...row, value: { ...row.value, ...patch } } : row,
      ),
    );
  }
  return (
    <details>
      <summary>Model metadata overrides ({rows.length})</summary>
      <p className="field-help">
        Optional owner declarations for exact model IDs on this connection only.
        Automatic uses unambiguous models.dev metadata or stays unknown. These
        declarations do not enable image sending or automatic tools, and the
        context declaration here does not change chat context limits.
      </p>
      <input
        type="hidden"
        name="modelOverrides"
        value={JSON.stringify(rows.map((row) => row.value))}
      />
      {rows.map(({ key, value }, index) => (
        <fieldset key={key}>
          <legend>Model override {index + 1}</legend>
          <label>
            Override model ID
            <input
              required
              maxLength={200}
              value={value.id}
              onChange={(event) =>
                update(key, { id: event.currentTarget.value })
              }
            />
          </label>
          <label>
            Declared context window
            <input
              type="number"
              min={1}
              max={10_000_000}
              step={1}
              placeholder="Automatic"
              value={value.contextWindow ?? ''}
              onChange={(event) =>
                update(key, {
                  contextWindow:
                    event.currentTarget.value === ''
                      ? undefined
                      : Number(event.currentTarget.value),
                })
              }
            />
          </label>
          {capabilities.map(([field, label]) => (
            <label key={field}>
              {label}
              <select
                value={
                  value[field] === undefined
                    ? 'automatic'
                    : String(value[field])
                }
                onChange={(event) =>
                  update(key, {
                    [field]:
                      event.currentTarget.value === 'automatic'
                        ? undefined
                        : event.currentTarget.value === 'true',
                  })
                }
              >
                <option value="automatic">Automatic / unknown</option>
                <option value="true">Supported</option>
                <option value="false">Unsupported</option>
              </select>
            </label>
          ))}
          <button
            type="button"
            onClick={() =>
              setRows((current) => current.filter((row) => row.key !== key))
            }
          >
            Remove model override {index + 1}
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        disabled={rows.length >= 32}
        onClick={() => {
          const row = { key: nextKey.current++, value: { id: '' } };
          setRows((current) => [...current, row]);
        }}
      >
        Add model override
      </button>
      <p className="field-help">
        Up to 32 exact IDs. Remove an override to return that model to automatic
        metadata. Chat instructions and context limits are configured separately
        in Context.
      </p>
    </details>
  );
}
