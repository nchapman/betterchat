import { useId } from 'react';
import type { GenerationParameters } from '../../../shared/context';

export function GenerationFields({
  value,
  onChange,
}: {
  value: GenerationParameters;
  onChange: (value: GenerationParameters) => void;
}) {
  const id = useId();
  function change(key: keyof GenerationParameters, text: string) {
    const next = { ...value };
    if (text === '') delete next[key];
    else next[key] = Number(text);
    onChange(next);
  }
  return (
    <>
      <div className="generation-fields">
        <div>
          <label>
            Temperature
            <input
              type="number"
              min={0}
              max={2}
              step={0.1}
              value={value.temperature ?? ''}
              aria-describedby={`${id}-temperature`}
              onChange={(event) => change('temperature', event.target.value)}
            />
          </label>
          <p className="field-help" id={`${id}-temperature`}>
            Optional. Omitted unless configured; not every model supports it.
          </p>
        </div>
        <div>
          <label>
            Maximum output tokens
            <input
              type="number"
              min={1}
              max={8192}
              step={1}
              value={value.maxOutputTokens ?? ''}
              aria-describedby={`${id}-output`}
              onChange={(event) =>
                change('maxOutputTokens', event.target.value)
              }
            />
          </label>
          <p className="field-help" id={`${id}-output`}>
            Blank inherits defaults; the fallback is 2048 tokens.
          </p>
        </div>
        <div>
          <label>
            Context window override
            <input
              type="number"
              min={128}
              max={2000000}
              step={1}
              value={value.contextWindow ?? ''}
              aria-describedby={`${id}-context`}
              onChange={(event) => change('contextWindow', event.target.value)}
            />
          </label>
          <p className="field-help" id={`${id}-context`}>
            Manual limit, not a detected capability. Estimates are approximate,
            not a model tokenizer.
          </p>
        </div>
      </div>
      <p className="field-help">Blank fields inherit defaults.</p>
    </>
  );
}
