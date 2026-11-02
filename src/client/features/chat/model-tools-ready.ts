import type { ModelSummary } from '../../../shared/models';
import type { ProviderSummary } from '../../../shared/providers';

/** Readiness for an exact model on an explicitly selected saved connection. */
export function isToolModelReady(
  provider: Pick<ProviderSummary, 'id' | 'modelOverrides'> | undefined,
  model: string,
  modelMetadata:
    Pick<ModelSummary, 'capabilities' | 'contextWindow'> | undefined,
  configuredContextWindow?: number,
): boolean {
  const toolOverride = provider?.modelOverrides?.find(
    (item) => item.id === model,
  );
  const contextWindow =
    configuredContextWindow ??
    toolOverride?.contextWindow ??
    modelMetadata?.contextWindow ??
    0;
  return Boolean(
    provider?.id &&
    model &&
    (toolOverride?.toolCalling ?? modelMetadata?.capabilities?.toolCalling) ===
      true &&
    Number.isSafeInteger(contextWindow) &&
    contextWindow > 0,
  );
}
