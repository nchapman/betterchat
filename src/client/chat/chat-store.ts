import { Chat } from '@ai-sdk/react';
import {
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithApprovalResponses,
} from 'ai';
import type {
  Chat as SavedChat,
  ChatMessage,
  ModelRef,
  SendMessageBody,
} from '../../shared/api';
import { errorFromResponse } from '../api/client';

/** Per-chat choices that are sent along with every message. */
export interface ChatSendOptions {
  model: ModelRef | null;
  projectId: string | null;
  webSearch: boolean;
}

export interface ChatEntry {
  chat: Chat<ChatMessage>;
  options: ChatSendOptions;
  /** Called once the server has accepted a message (the chat now exists). */
  onAccepted?: () => void;
  /** The message being sent, so a rejected one can be taken back. */
  sending?: ChatMessage;
  /** Text of the last message the server rejected, for the composer. */
  rejected?: { text: string };
  /** The pending stop request; a new send waits for it. */
  stopping?: Promise<unknown>;
  /** A stream reconnect in progress, before the SDK has set its status. */
  resuming?: boolean;
  resumed?: boolean;
}

/**
 * AI SDK `Chat` instances by chat id. Keeping them outside React lets a reply
 * keep streaming while the user switches chats or the URL changes from a new
 * chat to its permanent address.
 */
const entries = new Map<string, ChatEntry>();
const loaded = new WeakMap<SavedChat, ChatEntry>();

let onFinish: (id: string) => void = () => {};

/** Registers what to do after any reply finishes (e.g. refresh the chat list). */
export function setChatFinishHandler(handler: (id: string) => void) {
  onFinish = handler;
}

const isBusy = (entry: ChatEntry) =>
  entry.resuming ||
  entry.chat.status === 'submitted' ||
  entry.chat.status === 'streaming';

/** Returns the in-memory chat if it is still sending or streaming. */
export function getActiveChat(id: string): ChatEntry | undefined {
  const entry = entries.get(id);
  return entry && isBusy(entry) ? entry : undefined;
}

/** Starts an empty chat that does not exist on the server yet. */
export function createNewChat(options: ChatSendOptions): ChatEntry {
  return createEntry(crypto.randomUUID(), [], options);
}

/**
 * Runs `handler` once, when the server accepts the chat's next message (for a
 * new chat: when it starts to exist). Returns a function that cancels it.
 */
export function onceAccepted(entry: ChatEntry, handler: () => void) {
  entry.onAccepted = () => {
    entry.onAccepted = undefined;
    handler();
  };
  return () => {
    entry.onAccepted = undefined;
  };
}

/**
 * Creates the in-memory chat for a chat loaded from the server and resumes a
 * reply that may still be generating. Safe to call repeatedly with the same
 * loaded object.
 */
export function openSavedChat(
  saved: SavedChat,
  fallbackModel: ModelRef | null,
  resume = true,
): ChatEntry {
  // A background history refresh must never replace a live reply.
  const active = getActiveChat(saved.id);
  if (active) return active;
  let entry = loaded.get(saved);
  if (!entry) {
    const model =
      saved.providerId && saved.modelId
        ? { providerId: saved.providerId, modelId: saved.modelId }
        : fallbackModel;
    entry = createEntry(saved.id, saved.messages, {
      model,
      projectId: saved.projectId,
      webSearch: saved.webSearch,
    });
    loaded.set(saved, entry);
  }
  // Disk history is fine to display, but reconnect needs the latest saved tool
  // approval state. A replay contains only the current run, not that history.
  if (resume && !entry.resumed) {
    entry.resumed = true;
    entry.resuming = true;
    const reconnecting = entry;
    void entry.chat
      .resumeStream()
      .catch(() => {
        // Nothing to resume is the usual case on a fresh visit; the saved
        // history already rendered, so there is nothing to report.
      })
      .finally(() => {
        reconnecting.resuming = false;
      });
  }
  return entry;
}

export function forgetChat(id: string) {
  void entries.get(id)?.chat.stop();
  entries.delete(id);
}

function createEntry(
  id: string,
  messages: ChatMessage[],
  options: ChatSendOptions,
) {
  const entry = { options } as ChatEntry;
  entry.chat = new Chat<ChatMessage>({
    id,
    messages,
    transport: createTransport(entry),
    // Continue automatically once the user has answered every tool approval.
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    onFinish: () => {
      void Promise.resolve(entry.stopping)
        .catch(() => {})
        .then(() => onFinish(id));
    },
  });
  entries.set(id, entry);
  return entry;
}

/**
 * A new user message the server refused never reached the database. Remove it
 * so the next send has a valid parent, and hand its text back to the composer.
 */
function takeBackRejected(entry: ChatEntry) {
  const last = entry.chat.messages.at(-1);
  if (!last || last !== entry.sending || last.role !== 'user') return;
  entry.chat.messages = entry.chat.messages.slice(0, -1);
  const text = last.parts
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('');
  entry.rejected = { text };
}

/**
 * Sends only the newest message and the id of the message before it; the
 * server keeps the rest of the history. Stopping posts to the stop endpoint
 * because aborting the request alone would leave the server generating.
 */
function createTransport(entry: ChatEntry) {
  return new DefaultChatTransport<ChatMessage>({
    // Resuming replays the current run, not the whole reply: a run that
    // continues after a tool approval extends a message the client already has.
    resumeStreamIsReplay: false,
    fetch: async (input, init) => {
      const chatId = entry.chat.id;
      init?.signal?.addEventListener(
        'abort',
        () => {
          if (isBusy(entry))
            entry.stopping = fetch(`/api/chats/${chatId}/stop`, {
              method: 'POST',
            }).finally(() => {
              entry.stopping = undefined;
            });
        },
        { once: true },
      );
      const isSend = init?.method === 'POST';
      // The server accepts a new message only once the stopped run has ended.
      if (isSend) await entry.stopping?.catch(() => {});
      const response = await fetch(input, init);
      if (!response.ok) {
        if (isSend) takeBackRejected(entry);
        throw await errorFromResponse(response);
      }
      if (isSend) entry.onAccepted?.();
      return response;
    },
    prepareSendMessagesRequest: ({ id, messages, trigger }) => {
      const { model, projectId, webSearch } = entry.options;
      if (!model) throw new Error('Choose a model first.');
      entry.sending =
        trigger === 'submit-message' ? messages.at(-1) : undefined;
      const body: SendMessageBody = {
        message: messages.at(-1)!,
        parentId: messages.at(-2)?.id ?? null,
        model,
        projectId,
        webSearch,
      };
      return { api: `/api/chats/${id}/messages`, body };
    },
    prepareReconnectToStreamRequest: ({ id }) => ({
      api: `/api/chats/${id}/stream`,
    }),
  });
}
