import { randomUUID } from 'node:crypto';
import { and, count, eq, sql } from 'drizzle-orm';
import {
  projectInputSchema,
  projectSchema,
  type ProjectInput,
} from '../../shared/projects.js';
import type { openDatabase } from '../db/database.js';
import { projects, conversations } from '../db/schema.js';
import { ChatError } from '../spike/conversations.js';

export class ProjectService {
  constructor(private readonly db: ReturnType<typeof openDatabase>['db']) {}

  list(ownerId: string) {
    return this.db
      .select()
      .from(projects)
      .where(eq(projects.ownerId, ownerId))
      .all()
      .map((row) =>
        projectSchema.parse({
          id: row.id,
          name: row.name,
          instructions: row.instructions,
          model: row.model,
          revision: row.revision,
          parameters: JSON.parse(row.parameters) as unknown,
        }),
      );
  }

  get(ownerId: string, id: string) {
    const row = this.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, id), eq(projects.ownerId, ownerId)))
      .get();
    if (!row) throw new ChatError(404, 'Project not found.');
    return projectSchema.parse({
      id: row.id,
      name: row.name,
      instructions: row.instructions,
      model: row.model,
      revision: row.revision,
      parameters: JSON.parse(row.parameters) as unknown,
    });
  }

  save(ownerId: string, input: ProjectInput, id?: string) {
    const data = projectInputSchema.parse(input);
    return this.db.transaction(() => {
      if (id) {
        const current = this.get(ownerId, id);
        if (data.revision !== current.revision)
          throw new ChatError(
            409,
            'Project changed. Reload projects before saving.',
          );
        this.db
          .update(projects)
          .set({
            name: data.name,
            instructions: data.instructions,
            model: data.model,
            parameters: JSON.stringify(data.parameters ?? {}),
            revision: current.revision + 1,
          })
          .where(and(eq(projects.id, id), eq(projects.ownerId, ownerId)))
          .run();
        return this.get(ownerId, id);
      }
      const total = this.db
        .select({ value: count() })
        .from(projects)
        .where(eq(projects.ownerId, ownerId))
        .get()!.value;
      if (total >= 20)
        throw new ChatError(
          409,
          'This account has reached its 20-project limit.',
        );
      const project = {
        id: randomUUID(),
        name: data.name,
        instructions: data.instructions,
        model: data.model,
        parameters: data.parameters ?? {},
        revision: 0,
      };
      this.db
        .insert(projects)
        .values({
          ...project,
          ownerId,
          parameters: JSON.stringify(project.parameters),
        })
        .run();
      return project;
    });
  }

  delete(ownerId: string, id: string) {
    this.db.transaction(() => {
      this.get(ownerId, id);
      const member = this.db
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.ownerId, ownerId),
            sql`json_extract(${conversations.state}, '$.projectId') = ${id}`,
          ),
        )
        .limit(1)
        .get();
      // Never implicitly delete a transcript or detach a running conversation.
      if (member)
        throw new ChatError(
          409,
          'Move all chats out of this project before deleting it, including archived chats.',
        );
      this.db
        .delete(projects)
        .where(and(eq(projects.id, id), eq(projects.ownerId, ownerId)))
        .run();
    });
  }
}
