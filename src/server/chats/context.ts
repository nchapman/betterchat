import type { FileUIPart } from 'ai';
import type { ChatMessage, User } from '../../shared/api.js';
import type { FileRow } from '../db/schema.js';
import type { FileService, Passage } from '../files/files.js';
import { isImage } from '../files/extract.js';
import type { ProjectRow } from '../db/schema.js';
import { messageText } from './chats.js';

/** Rough token estimate; good enough for budgeting the context window. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);
const IMAGE_TOKENS = 1000;
const PASSAGES_PER_FILE = 12;

/** Uploaded files are referenced from messages as `/api/files/<id>`. */
export function fileIdFromUrl(url: string) {
  return url.match(/\/api\/files\/([\w-]+)$/)?.[1] ?? null;
}

interface ContextOptions {
  user: User;
  project: ProjectRow | null;
  contextWindow: number;
  vision: boolean;
  files: FileService;
  /** Tool definitions and the reply also need room in the window. */
  reservedTokens: number;
}

/**
 * Builds what the model sees: the system prompt (instructions and project
 * knowledge) and the history with attachments resolved, trimmed from the
 * oldest message until it fits the context window.
 */
export async function buildContext(
  history: ChatMessage[],
  options: ContextOptions,
) {
  const query = latestUserText(history);
  const system = systemPrompt(options, query);
  const resolved = await Promise.all(
    history.map((message) => resolveAttachments(message, query, options)),
  );
  const budget =
    options.contextWindow - options.reservedTokens - estimateTokens(system);
  const { messages, omitted } = fitToBudget(resolved, budget);
  return { system, messages, omitted };
}

function latestUserText(history: ChatMessage[]) {
  const last = history.findLast((message) => message.role === 'user');
  return last ? messageText(last) : '';
}

function systemPrompt(options: ContextOptions, query: string) {
  const sections = [
    `You are a helpful assistant. Today is ${new Date().toDateString()}.`,
    options.user.instructions.trim() &&
      `Instructions from the user:\n${options.user.instructions.trim()}`,
    options.project?.instructions.trim() &&
      `Instructions for this project:\n${options.project.instructions.trim()}`,
    options.project && projectKnowledge(options, options.project, query),
  ];
  return sections.filter(Boolean).join('\n\n');
}

/**
 * Project files are included whole when they fit in about a quarter of the
 * context window; otherwise the passages most relevant to the question are.
 */
function projectKnowledge(
  options: ContextOptions,
  project: ProjectRow,
  query: string,
) {
  const files = options.files
    .listProjectFiles(options.user.id, project.id)
    .filter((file) => file.text);
  if (!files.length) return '';
  const budget = options.contextWindow / 4;
  const total = files.reduce(
    (sum, file) => sum + estimateTokens(file.text!),
    0,
  );
  const body =
    total <= budget
      ? files.map((file) => fileBlock(file.name, file.text!)).join('\n\n')
      : passagesBlock(
          options.files.searchPassages(
            files.map((file) => file.id),
            query,
            Math.max(4, Math.floor(budget / 400)),
          ),
        );
  if (!body) return '';
  return `Project files the user has shared. Use them when relevant:\n\n${body}`;
}

function fileBlock(name: string, text: string) {
  return `<file name="${name.replace(/"/g, "'")}">\n${text}\n</file>`;
}

function passagesBlock(passages: Passage[]) {
  return passages
    .map((passage) => fileBlock(`${passage.fileName} (excerpt)`, passage.text))
    .join('\n\n');
}

/** Replaces uploaded-file parts with what the model can use. */
async function resolveAttachments(
  message: ChatMessage,
  query: string,
  options: ContextOptions,
): Promise<ChatMessage> {
  const ids = message.parts.flatMap((part) => {
    const id = part.type === 'file' ? fileIdFromUrl(part.url) : null;
    return id ? [id] : [];
  });
  if (!ids.length) return message;
  const rows = new Map(
    options.files.getMany(options.user.id, ids).map((row) => [row.id, row]),
  );
  const parts = await Promise.all(
    message.parts.map(async (part) => {
      if (part.type !== 'file') return part;
      const id = fileIdFromUrl(part.url);
      if (!id) return part;
      const row = rows.get(id);
      if (!row)
        return textPart(
          `[Attachment "${part.filename ?? 'file'}" was deleted.]`,
        );
      return attachmentPart(row, query, options);
    }),
  );
  return { ...message, parts };
}

async function attachmentPart(
  row: FileRow,
  query: string,
  options: ContextOptions,
): Promise<ChatMessage['parts'][number]> {
  if (isImage(row.mediaType)) {
    if (options.vision) {
      const bytes = await options.files.read(row);
      const image: FileUIPart = {
        type: 'file',
        mediaType: row.mediaType,
        filename: row.name,
        url: `data:${row.mediaType};base64,${bytes.toString('base64')}`,
      };
      return image;
    }
    return textPart(
      row.text
        ? fileBlock(`${row.name} (text found in image)`, row.text)
        : `[Image "${row.name}" attached; this model cannot view images.]`,
    );
  }
  if (!row.text) return textPart(`[File "${row.name}" has no readable text.]`);
  // A single document may use up to half of the window.
  if (estimateTokens(row.text) <= options.contextWindow / 2)
    return textPart(fileBlock(row.name, row.text));
  const passages = options.files.searchPassages(
    [row.id],
    query,
    PASSAGES_PER_FILE,
  );
  return textPart(
    passages.length
      ? `[File "${row.name}" is too long to include; relevant excerpts follow.]\n\n${passagesBlock(passages)}`
      : fileBlock(
          `${row.name} (beginning)`,
          row.text.slice(0, options.contextWindow),
        ),
  );
}

function textPart(text: string) {
  return { type: 'text' as const, text };
}

function messageTokens(message: ChatMessage) {
  return message.parts.reduce((sum, part) => {
    if (part.type === 'file' && part.url.startsWith('data:'))
      return sum + IMAGE_TOKENS;
    return sum + estimateTokens(JSON.stringify(part));
  }, 0);
}

/**
 * Drops the oldest messages until the rest fit the budget. The latest message
 * is always kept, and the history never starts with an assistant turn.
 */
export function fitToBudget(messages: ChatMessage[], budget: number) {
  let total = 0;
  let start = messages.length;
  while (start > 0) {
    const tokens = messageTokens(messages[start - 1]!);
    if (start < messages.length && total + tokens > budget) break;
    total += tokens;
    start--;
  }
  while (start < messages.length - 1 && messages[start]!.role !== 'user')
    start++;
  return { messages: messages.slice(start), omitted: start };
}
