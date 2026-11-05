import type { Chat, ChatMessage } from '../../shared/api.js';

/** Renders a chat as a Markdown document for download. */
export function chatToMarkdown(chat: Chat) {
  const sections = [`# ${chat.title || 'Untitled chat'}`];
  for (const message of chat.messages) {
    sections.push(`## ${message.role === 'user' ? 'You' : 'Assistant'}`);
    sections.push(...message.parts.flatMap(partToMarkdown));
  }
  return sections.join('\n\n') + '\n';
}

function partToMarkdown(part: ChatMessage['parts'][number]): string[] {
  if (part.type === 'text') return part.text.trim() ? [part.text.trim()] : [];
  if (part.type === 'file') return [`📎 ${part.filename ?? 'Attachment'}`];
  if (part.type === 'source-url')
    return [`Source: [${part.title ?? part.url}](${part.url})`];
  if (part.type === 'dynamic-tool') return [`> Used tool \`${part.toolName}\``];
  if (part.type.startsWith('tool-'))
    return [`> Used tool \`${part.type.slice(5)}\``];
  return [];
}

export function markdownFileName(chat: Chat) {
  const base = (chat.title || 'chat')
    .replace(/[^\p{L}\p{N} _-]+/gu, '')
    .trim()
    .slice(0, 60);
  return `${base || 'chat'}.md`;
}
