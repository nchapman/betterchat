import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { Project, projectSchema } from '../../shared/api.js';
import type { Db } from '../db/index.js';
import { projects, type ProjectRow } from '../db/schema.js';
import { notFound } from '../http.js';

type ProjectInput = z.infer<typeof projectSchema>;

export function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    instructions: row.instructions,
    providerId: row.providerId,
    modelId: row.modelId,
    createdAt: row.createdAt.getTime(),
  };
}

export class ProjectService {
  constructor(private readonly db: Db) {}

  list(userId: string) {
    return this.db
      .select()
      .from(projects)
      .where(eq(projects.userId, userId))
      .orderBy(projects.name)
      .all()
      .map(toProject);
  }

  get(userId: string, id: string): ProjectRow {
    const row = this.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, id), eq(projects.userId, userId)))
      .get();
    if (!row) throw notFound('Project not found.');
    return row;
  }

  create(userId: string, input: ProjectInput) {
    const row = this.db
      .insert(projects)
      .values({
        id: randomUUID(),
        userId,
        name: input.name,
        instructions: input.instructions ?? '',
        providerId: input.providerId ?? null,
        modelId: input.modelId ?? null,
      })
      .returning()
      .get();
    return toProject(row);
  }

  update(userId: string, id: string, input: Partial<ProjectInput>) {
    this.get(userId, id);
    const values = Object.fromEntries(
      Object.entries(input).filter(([, value]) => value !== undefined),
    );
    const row = Object.keys(values).length
      ? this.db
          .update(projects)
          .set(values)
          .where(eq(projects.id, id))
          .returning()
          .get()
      : this.get(userId, id);
    return toProject(row);
  }

  delete(userId: string, id: string) {
    this.get(userId, id);
    this.db.delete(projects).where(eq(projects.id, id)).run();
  }
}
