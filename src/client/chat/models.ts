import type { Model, ModelRef, Project } from '../../shared/api';
import { readModelPreferences } from '../lib/storage';

export function findModel(models: Model[], ref: ModelRef | null) {
  return ref
    ? models.find(
        (m) => m.providerId === ref.providerId && m.id === ref.modelId,
      )
    : undefined;
}

/** The model a new chat starts with: project default, last used, or first. */
export function defaultModel(
  models: Model[],
  project?: Project,
): ModelRef | null {
  const candidates: (ModelRef | undefined)[] = [
    project?.providerId && project.modelId
      ? { providerId: project.providerId, modelId: project.modelId }
      : undefined,
    ...readModelPreferences().recents,
  ];
  for (const ref of candidates) if (ref && findModel(models, ref)) return ref;
  const first = models[0];
  return first ? { providerId: first.providerId, modelId: first.id } : null;
}
