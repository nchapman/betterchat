import { z } from 'zod';
import { ChatError } from '../spike/conversations.js';
import { and, count, desc, eq, sql, isNull, or } from 'drizzle-orm';
import { conversationSchema, type Conversation } from '../../shared/chat.js';
import type { openDatabase } from '../db/database.js';
import {
  chatCommands,
  conversations,
  conversationSummaries,
} from '../db/schema.js';
import type { ConversationPersistence } from '../spike/conversations.js';
import {
  type HistoryPage,
  type HistoryQuery,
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

  historyPage(ownerId: string, input: HistoryQuery): HistoryPage {
    const t = conversationSummaries;
    const conditions = [
      eq(t.ownerId, ownerId),
      eq(t.archived, input.archived === 'true'),
    ];
    if (input.projectId)
      conditions.push(
        input.projectId === 'unassigned'
          ? isNull(t.projectId)
          : eq(t.projectId, input.projectId),
      );
    const latest = !input.cursor
      ? this.db
          .select({ id: t.id })
          .from(t)
          .where(and(...conditions))
          .orderBy(desc(t.updatedAt), desc(t.id))
          .limit(1)
          .get()
      : undefined;
    if (input.cursor) {
      try {
        if (
          input.cursor.length > 1024 ||
          !/^[A-Za-z0-9_-]+$/.test(input.cursor)
        )
          throw new Error();
        const decoded = Buffer.from(input.cursor, 'base64url');
        if (decoded.toString('base64url') !== input.cursor) throw new Error();
        const cursor = z
          .object({
            id: z.uuid(),
            pinned: z.boolean(),
            updatedAt: z.number().int().nonnegative(),
            archived: z.enum(['true', 'false']),
            projectId: z.union([z.uuid(), z.literal('unassigned')]).nullable(),
          })
          .strict()
          .parse(JSON.parse(decoded.toString('utf8')));
        if (
          cursor.archived !== input.archived ||
          cursor.projectId !== (input.projectId ?? null)
        )
          throw new Error();
        conditions.push(
          sql`(${t.pinned}, ${t.updatedAt}, ${t.id}) < (${Number(cursor.pinned)}, ${cursor.updatedAt}, ${cursor.id})`,
        );
      } catch {
        throw new ChatError(400, 'Invalid history cursor.');
      }
    }
    const rows = this.db
      .select()
      .from(t)
      .where(and(...conditions))
      .orderBy(desc(t.pinned), desc(t.updatedAt), desc(t.id))
      .limit(51)
      .all();
    const items = rows.slice(0, 50).map((row) => ({
      id: row.id,
      revision: row.revision,
      pinned: row.pinned,
      archived: row.archived,
      projectId: row.projectId,
      runStatus: row.runStatus,
      updatedAt: row.updatedAt,
      title:
        row.title ??
        row.firstUserText?.replace(/\s+/g, ' ').slice(0, 120) ??
        'New conversation',
    }));
    const last = items.at(-1);
    return {
      items,
      ...(!input.cursor ? { latestId: latest?.id ?? null } : {}),
      nextCursor:
        rows.length > 50 && last
          ? Buffer.from(
              JSON.stringify({
                id: last.id,
                pinned: last.pinned,
                updatedAt: last.updatedAt,
                archived: input.archived,
                projectId: input.projectId ?? null,
              }),
            ).toString('base64url')
          : null,
    };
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
        snippet(history_fts, -1, '', '', '…', 24) AS excerpt, c.title, c.first_user_text AS firstUserText, c.archived
      FROM history_fts h JOIN conversation_summaries c ON c.id = h.conversation_id
      WHERE history_fts MATCH ? AND h.owner_id = ? AND c.owner_id = ?
      ORDER BY rank LIMIT 50
    `,
      )
      .all(`{title body} : (${query})`, ownerId, ownerId) as {
      conversationId: string;
      messageId: string;
      excerpt: string;
      title: string | null;
      firstUserText: string | null;
      archived: number;
    }[];
    return rows.flatMap((row) => {
      return [
        {
          conversationId: row.conversationId,
          messageId: row.messageId || null,
          title:
            row.title ??
            row.firstUserText?.replace(/\s+/g, ' ').slice(0, 120) ??
            'New conversation',
          excerpt: row.excerpt,
          archived: Boolean(row.archived),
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
    const saved = this.db
      .update(conversations)
      .set({ state: JSON.stringify(state), updatedAt: this.now() })
      .where(
        and(eq(conversations.ownerId, ownerId), eq(conversations.id, state.id)),
      )
      .run();
    if (saved.changes !== 1)
      throw new Error('Cannot save an unavailable conversation.');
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
    // Select IDs first: recover unfinished runs and quarantine missing summaries
    // without materializing every transcript (including potentially damaged ones).
    const ids = this.db
      .select({ id: conversations.id })
      .from(conversations)
      .leftJoin(
        conversationSummaries,
        eq(conversationSummaries.id, conversations.id),
      )
      .where(
        or(
          eq(conversationSummaries.runStatus, 'running'),
          isNull(conversationSummaries.id),
          // A failed final checkpoint can leave a terminal run with an active
          // call. Recover those too; no wait/effect is ever resumed on boot.
          sql`EXISTS (
            SELECT 1 FROM json_each(
              CASE WHEN json_valid(${conversations.state}) THEN ${conversations.state} ELSE '{}' END,
              '$.run.toolCalls'
            ) AS tool_call
            WHERE json_extract(CASE WHEN tool_call.type = 'object' THEN tool_call.value ELSE '{}' END, '$.status')
              IN ('awaiting-approval', 'approved', 'running')
          )`,
          sql`EXISTS (
            SELECT 1 FROM json_each(
              CASE WHEN json_valid(${conversations.state}) THEN ${conversations.state} ELSE '{}' END,
              '$.toolHistory'
            ) AS tool_history
            WHERE json_extract(CASE WHEN tool_history.type = 'object' THEN tool_history.value ELSE '{}' END, '$.call.status')
              IN ('awaiting-approval', 'approved', 'running')
          )`,
        ),
      )
      .all();
    for (const { id } of ids) {
      const row = this.db
        .select({ id: conversations.id, state: conversations.state })
        .from(conversations)
        .where(eq(conversations.id, id))
        .get();
      if (!row) continue;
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
      let recovered = state.run?.status === 'running';
      let currentCallInterrupted = false;
      const interrupted = new Set(['awaiting-approval', 'approved', 'running']);
      for (const call of state.run?.toolCalls ?? []) {
        if (interrupted.has(call.status)) {
          recovered = true;
          currentCallInterrupted = true;
          call.status = 'interrupted';
          call.error =
            'The server restarted. The tool outcome may be unknown; inspect prior history before approving another call.';
        }
      }
      for (const item of state.toolHistory ?? []) {
        if (interrupted.has(item.call.status)) {
          recovered = true;
          item.call.status = 'interrupted';
          item.call.error =
            'The server restarted. The tool outcome may be unknown; inspect prior history before approving another call.';
        }
      }
      for (const message of state.messages) {
        if (!message.toolCalls) continue;
        message.toolCalls = message.toolCalls.map(
          (call) =>
            state.run?.toolCalls?.find((current) => current.id === call.id) ??
            state.toolHistory?.find((item) => item.call.id === call.id)?.call ??
            call,
        );
      }
      if (!recovered) continue;
      if (
        state.run &&
        (state.run.status === 'running' || currentCallInterrupted)
      ) {
        state.run.status = 'failed';
        state.run.error = state.run.toolCalls?.length
          ? 'The server restarted during generation. Inspect prior tool history before retrying.'
          : 'The server restarted during generation. You can retry.';
      }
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
