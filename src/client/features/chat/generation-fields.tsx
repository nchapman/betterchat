import type { GenerationParameters } from '../../../shared/context';

export function GenerationFields({
  value,
  onChange,
}: {
  value: GenerationParameters;
  onChange: (value: GenerationParameters) => void;
}) {
  function change(key: keyof GenerationParameters, text: string) {
    const next = { ...value };
    if (text === '') delete next[key];
    else next[key] = Number(text);
    onChange(next);
  }
  return (
    <>
      <label>
        Temperature
        <input
          type="number"
          min={0}
          max={2}
          step={0.1}
          value={value.temperature ?? ''}
          onChange={(event) => change('temperature', event.target.value)}
        />
      </label>
      <label>
        Maximum output tokens
        <input
          type="number"
          min={1}
          max={8192}
          step={1}
          value={value.maxOutputTokens ?? ''}
          onChange={(event) => change('maxOutputTokens', event.target.value)}
        />
      </label>
      <label>
        Context window override
        <input
          type="number"
          min={128}
          max={2000000}
          step={1}
          value={value.contextWindow ?? ''}
          onChange={(event) => change('contextWindow', event.target.value)}
        />
      </label>
      <p className="field-help">
        Blank fields inherit defaults. Output defaults to 2048 tokens.
        Temperature is omitted unless configured; not every model supports it.
        The context window is a manual limit, not a detected capability.
        Estimates are approximate, not a model tokenizer.
      </p>
    </>
  );
}
