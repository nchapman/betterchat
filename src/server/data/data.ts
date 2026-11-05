import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Chat, Project } from '../../shared/api.js';
import type { Db } from '../db/index.js';
import { chats, messages, projects } from '../db/schema.js';
import type { ChatService } from '../chats/chats.js';
import { messageText } from '../chats/chats.js';
import { toProject } from '../projects/projects.js';

export interface DataExport {
  format: 'betterchat';
  version: 1;
  exportedAt: string;
  projects: Project[];
  chats: Chat[];
}

const importSchema = z.object({
  format: z.literal('betterchat'),
  version: z.literal(1),
  projects: z.array(
    z.object({
      id: z.string(),
      name: z.string().min(1).max(80),
      instructions: z.string().default(''),
    }),
  ),
  chats: z.array(
    z.object({
      title: z.string().max(200).default(''),
      pinned: z.boolean().default(false),
      archived: z.boolean().default(false),
      projectId: z.string().nullable().default(null),
      providerId: z.string().nullable().default(null),
      modelId: z.string().nullable().default(null),
      updatedAt: z.number().optional(),
      messages: z.array(
        z.object({
          role: z.enum(['user', 'assistant']),
          parts: z.array(z.looseObject({ type: z.string() })),
          metadata: z.looseObject({}).optional(),
        }),
      ),
    }),
  ),
});

/** Whole-account export and import of chats and projects as JSON. */
export class DataService {
  constructor(
    private readonly db: Db,
    private readonly chatService: ChatService,
  ) {}

  export(userId: string): DataExport {
    const projectRows = this.db
      .select()
      .from(projects)
      .where(eq(projects.userId, userId))
      .all();
    const chatIds = this.db
      .select({ id: chats.id })
      .from(chats)
      .where(eq(chats.userId, userId))
      .all();
    return {
      format: 'betterchat',
      version: 1,
      exportedAt: new Date().toISOString(),
      projects: projectRows.map(toProject),
      chats: chatIds.map(({ id }) => this.chatService.get(userId, id)),
    };
  }

  /** Adds the exported chats and projects as new copies; nothing is replaced. */
  import(userId: string, input: unknown) {
    const data = importSchema.parse(input);
    return this.db.transaction((tx) => {
      const projectIds = new Map<string, string>();
      for (const project of data.projects) {
        const id = randomUUID();
        projectIds.set(project.id, id);
        tx.insert(projects)
          .values({
            id,
            userId,
            name: project.name,
            instructions: project.instructions,
          })
          .run();
      }
      for (const chat of data.chats) {
        const chatId = randomUUID();
        tx.insert(chats)
          .values({
            id: chatId,
            userId,
            title: chat.title,
            pinned: chat.pinned,
            archived: chat.archived,
            projectId: chat.projectId
              ? (projectIds.get(chat.projectId) ?? null)
              : null,
            providerId: chat.providerId,
            modelId: chat.modelId,
            updatedAt: new Date(chat.updatedAt ?? Date.now()),
          })
          .run();
        chat.messages.forEach((message, position) => {
          const parts = message.parts as Chat['messages'][number]['parts'];
          tx.insert(messages)
            .values({
              id: randomUUID(),
              chatId,
              position,
              role: message.role,
              parts,
              metadata: message.metadata ?? null,
              text: messageText({ id: '', role: message.role, parts }),
            })
            .run();
        });
      }
      return { projects: data.projects.length, chats: data.chats.length };
    });
  }
}
