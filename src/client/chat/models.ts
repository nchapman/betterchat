import type { Model, ModelList, ModelRef, Project } from '../../shared/api';
import { readModelPreferences } from '../lib/storage';

export function findModel(models: Model[], ref: ModelRef | null) {
  return ref
    ? models.find(
        (m) => m.providerId === ref.providerId && m.id === ref.modelId,
      )
    : undefined;
}

/**
 * The model a new chat starts with: the project's default, the user's last
 * used model, the owner's default, or else the first available.
 */
export function defaultModel(
  { models, defaultModel: instanceDefault }: ModelList,
  project?: Project,
): ModelRef | null {
  const candidates: (ModelRef | null | undefined)[] = [
    project?.providerId && project.modelId
      ? { providerId: project.providerId, modelId: project.modelId }
      : undefined,
    ...readModelPreferences().recents,
    instanceDefault,
  ];
  for (const ref of candidates) if (ref && findModel(models, ref)) return ref;
  const first = models[0];
  return first ? { providerId: first.providerId, modelId: first.id } : null;
}
