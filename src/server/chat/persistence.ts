import { and, count, desc, eq } from 'drizzle-orm';
import { conversationSchema, type Conversation } from '../../shared/chat.js';
import type { openDatabase } from '../db/database.js';
import { chatCommands, conversations } from '../db/schema.js';
import type { ConversationPersistence } from '../spike/conversations.js';
import {
  conversationTitle,
  type HistorySearchResult,
} from '../../shared/history.js';

type Db = ReturnType<typeof openDatabase>['db'];

export class SqliteConversationPersistence implements ConversationPersistence {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  count(ownerId: string) {
    return this.db
      .select({ value: count() })
      .from(conversations)
      .where(eq(conversations.ownerId, ownerId))
      .get()!.value;
  }

  list(ownerId: string) {
    return this.db
      .select({ state: conversations.state })
      .from(conversations)
      .where(eq(conversations.ownerId, ownerId))
      .orderBy(desc(conversations.updatedAt))
      .all()
      .flatMap((row) => {
        try {
          const parsed = conversationSchema.safeParse(JSON.parse(row.state));
          return parsed.success ? [parsed.data] : [];
        } catch {
          return [];
        }
      });
  }

  search(ownerId: string, text: string): HistorySearchResult[] {
    // Each term is quoted: user input is data, never an FTS expression.
    const terms = text.trim().split(/\s+/).filter(Boolean).slice(0, 10);
    if (!terms.length) return [];
    const query = terms
      .map((term) => `"${term.replaceAll('"', '""')}"`)
      .join(' AND ');
    const rows = this.db.$client
      .prepare(
        `
      SELECT h.conversation_id AS conversationId, h.message_id AS messageId,
        snippet(history_fts, -1, '', '', '…', 24) AS excerpt, c.state
      FROM history_fts h JOIN conversations c ON c.id = h.conversation_id
      WHERE history_fts MATCH ? AND h.owner_id = ? AND c.owner_id = ?
      ORDER BY rank LIMIT 50
    `,
      )
      .all(`{title body} : (${query})`, ownerId, ownerId) as {
      conversationId: string;
      messageId: string;
      excerpt: string;
      state: string;
    }[];
    return rows.flatMap((row) => {
      const parsed = conversationSchema.safeParse(JSON.parse(row.state));
      if (!parsed.success) return [];
      return [
        {
          conversationId: row.conversationId,
          messageId: row.messageId || null,
          title: conversationTitle(parsed.data),
          excerpt: row.excerpt,
          archived: Boolean(parsed.data.archived),
        },
      ];
    });
  }

  delete(ownerId: string, id: string) {
    return (
      this.db
        .delete(conversations)
        .where(
          and(eq(conversations.ownerId, ownerId), eq(conversations.id, id)),
        )
        .run().changes > 0
    );
  }

  create(ownerId: string, state: Conversation) {
    const now = this.now();
    this.db
      .insert(conversations)
      .values({
        id: state.id,
        ownerId,
        state: JSON.stringify(state),
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }

  load(ownerId: string, id: string) {
    const row = this.db
      .select({ state: conversations.state })
      .from(conversations)
      .where(and(eq(conversations.ownerId, ownerId), eq(conversations.id, id)))
      .get();
    if (!row) return undefined;
    const parsed = conversationSchema.safeParse(JSON.parse(row.state));
    if (!parsed.success)
      throw new Error('Stored conversation data is invalid.');
    return parsed.data;
  }

  save(ownerId: string, state: Conversation) {
    this.db
      .update(conversations)
      .set({ state: JSON.stringify(state), updatedAt: this.now() })
      .where(
        and(eq(conversations.ownerId, ownerId), eq(conversations.id, state.id)),
      )
      .run();
  }

  commandHash(ownerId: string, id: string, requestId: string) {
    const row = this.db
      .select({ hash: chatCommands.hash })
      .from(chatCommands)
      .innerJoin(
        conversations,
        eq(conversations.id, chatCommands.conversationId),
      )
      .where(
        and(
          eq(conversations.ownerId, ownerId),
          eq(chatCommands.conversationId, id),
          eq(chatCommands.requestId, requestId),
        ),
      )
      .get();
    return row?.hash;
  }

  saveCommand(
    ownerId: string,
    id: string,
    requestId: string,
    hash: string,
    state: Conversation,
  ) {
    this.db.transaction((transaction) => {
      const ownedConversation = transaction
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(eq(conversations.ownerId, ownerId), eq(conversations.id, id)),
        )
        .get();
      if (!ownedConversation)
        throw new Error(
          'Cannot save a command for an unavailable conversation.',
        );
      transaction
        .insert(chatCommands)
        .values({
          conversationId: id,
          requestId,
          hash,
          createdAt: this.now(),
        })
        .run();
      transaction
        .update(conversations)
        .set({ state: JSON.stringify(state), updatedAt: this.now() })
        .where(
          and(eq(conversations.ownerId, ownerId), eq(conversations.id, id)),
        )
        .run();
    });
  }

  commandCount(ownerId: string, id: string) {
    return this.db
      .select({ value: count() })
      .from(chatCommands)
      .innerJoin(
        conversations,
        eq(conversations.id, chatCommands.conversationId),
      )
      .where(
        and(
          eq(conversations.ownerId, ownerId),
          eq(chatCommands.conversationId, id),
        ),
      )
      .get()!.value;
  }

  recoverInterrupted() {
    const rows = this.db.select().from(conversations).all();
    for (const row of rows) {
      let state: Conversation;
      try {
        const parsed = conversationSchema.safeParse(JSON.parse(row.state));
        if (!parsed.success) throw new Error('Invalid stored schema');
        state = parsed.data;
      } catch {
        // Quarantine bad rows to the individual read path; one damaged chat must
        // not prevent the account service and all other conversations from booting.
        console.warn(`Skipping recovery for invalid conversation ${row.id}.`);
        continue;
      }
      if (state.run?.status !== 'running') continue;
      state.run.status = 'failed';
      state.run.error =
        'The server restarted during generation. You can retry.';
      state.revision++;
      try {
        this.db
          .update(conversations)
          .set({ state: JSON.stringify(state), updatedAt: this.now() })
          .where(eq(conversations.id, row.id))
          .run();
      } catch {
        console.warn(`Could not recover interrupted conversation ${row.id}.`);
      }
    }
  }
}
