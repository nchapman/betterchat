import { and, desc, eq, gt, like, max, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type {
  Chat,
  ChatMessage,
  ChatSearchResult,
  ChatSummary,
  chatUpdateSchema,
} from '../../shared/api.js';
import type { Db } from '../db/index.js';
import {
  chats,
  messages,
  type ChatRow,
  type MessageRow,
} from '../db/schema.js';
import { HttpError, notFound } from '../http.js';

const TITLE_LENGTH = 80;

function toSummary(row: ChatRow): ChatSummary {
  return {
    id: row.id,
    title: row.title,
    pinned: row.pinned,
    archived: row.archived,
    projectId: row.projectId,
    updatedAt: row.updatedAt.getTime(),
  };
}

function toMessage(row: MessageRow): ChatMessage {
  return {
    id: row.id,
    role: row.role,
    parts: row.parts as ChatMessage['parts'],
    ...(row.metadata ? { metadata: row.metadata } : {}),
  };
}

/** The plain text of a message, used for search and titles. */
export function messageText(message: ChatMessage) {
  return message.parts
    .flatMap((part) => (part.type === 'text' ? [part.text] : []))
    .join('\n')
    .trim();
}

function titleFrom(text: string) {
  const line = text.split('\n').find((value) => value.trim()) ?? '';
  return line.length > TITLE_LENGTH
    ? `${line.slice(0, TITLE_LENGTH - 1).trimEnd()}…`
    : line.trim();
}

/** Chats and their messages. Every method is scoped to the owning user. */
export class ChatService {
  constructor(private readonly db: Db) {}

  list(userId: string, options: { archived: boolean }): ChatSummary[] {
    return this.db
      .select()
      .from(chats)
      .where(
        and(eq(chats.userId, userId), eq(chats.archived, options.archived)),
      )
      .orderBy(desc(chats.pinned), desc(chats.updatedAt))
      .all()
      .map(toSummary);
  }

  /** Matches titles and message text; most recent chats first. */
  search(userId: string, query: string): ChatSearchResult[] {
    const words = query.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!words.length) return [];
    const match = words.map((word) => `"${word}"*`).join(' ');
    const rows = this.db
      .select({
        chat: chats,
        snippet: sql<string | null>`(
          SELECT snippet(messages_fts, 0, '', '', '…', 12)
          FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
          WHERE messages_fts MATCH ${match} AND m.chat_id = "chats"."id"
          LIMIT 1
        )`,
      })
      .from(chats)
      .where(
        and(
          eq(chats.userId, userId),
          or(
            like(chats.title, `%${query.trim()}%`),
            sql`EXISTS (
              SELECT 1 FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid
              WHERE messages_fts MATCH ${match} AND m.chat_id = "chats"."id"
            )`,
          ),
        ),
      )
      .orderBy(desc(chats.updatedAt))
      .limit(50)
      .all();
    return rows.map(({ chat, snippet }) => ({
      ...toSummary(chat),
      snippet: snippet ?? '',
    }));
  }

  get(userId: string, id: string): Chat {
    const row = this.row(userId, id);
    return {
      ...toSummary(row),
      providerId: row.providerId,
      modelId: row.modelId,
      webSearch: row.webSearch,
      messages: this.messages(id),
    };
  }

  row(userId: string, id: string): ChatRow {
    const row = this.db
      .select()
      .from(chats)
      .where(and(eq(chats.id, id), eq(chats.userId, userId)))
      .get();
    if (!row) throw notFound('Chat not found.');
    return row;
  }

  /** The user's chat with this id, or undefined if it does not exist yet. */
  find(userId: string, id: string): ChatRow | undefined {
    const existing = this.db.select().from(chats).where(eq(chats.id, id)).get();
    if (existing && existing.userId !== userId)
      throw notFound('Chat not found.');
    return existing;
  }

  /** Returns the chat, creating it when the client starts a new one. */
  ensure(
    userId: string,
    id: string,
    values: Pick<ChatRow, 'projectId' | 'providerId' | 'modelId' | 'webSearch'>,
  ): ChatRow {
    const existing = this.find(userId, id);
    if (existing) {
      return this.db
        .update(chats)
        .set({
          providerId: values.providerId,
          modelId: values.modelId,
          webSearch: values.webSearch,
        })
        .where(eq(chats.id, id))
        .returning()
        .get();
    }
    if (!/^[\w-]{8,64}$/.test(id)) throw new HttpError(400, 'Invalid chat id.');
    return this.db
      .insert(chats)
      .values({ id, userId, ...values, updatedAt: new Date() })
      .returning()
      .get();
  }

  update(
    userId: string,
    id: string,
    changes: z.infer<typeof chatUpdateSchema>,
  ) {
    this.row(userId, id);
    const values = Object.fromEntries(
      Object.entries(changes).filter(([, value]) => value !== undefined),
    );
    if (Object.keys(values).length)
      this.db.update(chats).set(values).where(eq(chats.id, id)).run();
    return toSummary(this.row(userId, id));
  }

  delete(userId: string, id: string) {
    this.row(userId, id);
    this.db.delete(chats).where(eq(chats.id, id)).run();
  }

  messages(chatId: string): ChatMessage[] {
    return this.db
      .select()
      .from(messages)
      .where(eq(messages.chatId, chatId))
      .orderBy(messages.position)
      .all()
      .map(toMessage);
  }

  /**
   * Records an incoming message from the client. History is kept up to
   * `parentId`; anything after it is replaced by `message`. This single rule
   * covers new messages, edits, regenerations, and tool approval responses.
   */
  receive(chatId: string, message: ChatMessage, parentId: string | null) {
    this.db.transaction((tx) => {
      let position = 0;
      if (parentId) {
        const parent = tx
          .select({ position: messages.position })
          .from(messages)
          .where(and(eq(messages.chatId, chatId), eq(messages.id, parentId)))
          .get();
        if (!parent)
          throw new HttpError(409, 'This chat changed. Reload and try again.');
        position = parent.position + 1;
      }
      tx.delete(messages)
        .where(
          and(eq(messages.chatId, chatId), gt(messages.position, position - 1)),
        )
        .run();
      // An edited message may reuse its id after the truncation above.
      tx.delete(messages)
        .where(and(eq(messages.chatId, chatId), eq(messages.id, message.id)))
        .run();
      tx.insert(messages)
        .values({ ...this.columns(message), chatId, position })
        .run();
      const chat = tx.select().from(chats).where(eq(chats.id, chatId)).get();
      const title =
        !chat?.title && message.role === 'user'
          ? titleFrom(messageText(message))
          : undefined;
      tx.update(chats)
        .set({ updatedAt: new Date(), ...(title ? { title } : {}) })
        .where(eq(chats.id, chatId))
        .run();
    });
  }

  /** Saves the assistant's reply, updating it if it continues a message. */
  saveReply(chatId: string, message: ChatMessage) {
    this.db.transaction((tx) => {
      const existing = tx
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.chatId, chatId), eq(messages.id, message.id)))
        .get();
      if (existing) {
        tx.update(messages)
          .set(this.columns(message))
          .where(eq(messages.id, message.id))
          .run();
      } else {
        const last = tx
          .select({ position: max(messages.position) })
          .from(messages)
          .where(eq(messages.chatId, chatId))
          .get();
        tx.insert(messages)
          .values({
            ...this.columns(message),
            chatId,
            position: (last?.position ?? -1) + 1,
          })
          .run();
      }
      tx.update(chats)
        .set({ updatedAt: new Date() })
        .where(eq(chats.id, chatId))
        .run();
    });
  }

  private columns(message: ChatMessage) {
    return {
      id: message.id,
      role: message.role,
      parts: message.parts,
      metadata: (message.metadata ?? null) as Record<string, unknown> | null,
      text: messageText(message),
    };
  }
}
