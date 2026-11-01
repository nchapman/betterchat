import type { ModelSummary } from '../../../shared/models';

export function ModelInfo({ model }: { model: ModelSummary | undefined }) {
  function source(
    field: NonNullable<ModelSummary['overrideFields']>[number],
    known: boolean,
  ) {
    return model?.overrideFields?.includes(field)
      ? 'owner override'
      : known && model?.metadataSource === 'models.dev'
        ? 'models.dev'
        : 'unknown';
  }
  return (
    <details className="model-info field-help">
      <summary>
        Model info
        {model?.contextWindow
          ? ` · ${model.contextWindow.toLocaleString()} context tokens`
          : ' · context unknown'}
      </summary>
      <p>
        Context window: {model?.contextWindow?.toLocaleString() ?? 'Unknown'} (
        {source('contextWindow', model?.contextWindow !== undefined)})
      </p>
      {(
        [
          ['imageInput', 'Image input'],
          ['toolCalling', 'Tool calling'],
          ['reasoning', 'Reasoning'],
        ] as const
      ).map(([field, label]) => {
        const value = model?.capabilities?.[field];
        return (
          <p key={field}>
            {label}:{' '}
            {value === undefined
              ? 'Unknown'
              : value
                ? 'Supported'
                : 'Unsupported'}{' '}
            ({source(field, value !== undefined)})
          </p>
        );
      })}
      <p>
        Declarations are not capability guarantees. Images require explicit
        consent, a saved connection, and declared image support for the exact
        selected model. Tools require explicit manual approval; automatic tools
        are not implemented. Configure generation limits in Context; metadata
        does not change those limits.
      </p>
    </details>
  );
}
