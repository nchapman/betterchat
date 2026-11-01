import type { ModelSummary } from '../../../shared/models';

export function filterModels(models: ModelSummary[], query: string) {
  const needle = query.trim().toLocaleLowerCase();
  const matches = models.filter((model) =>
    `${model.name}\n${model.id}`.toLocaleLowerCase().includes(needle),
  );
  return { results: matches.slice(0, 50), count: matches.length };
}
