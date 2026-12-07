import { useQueryClient } from '@tanstack/react-query';
import { Pin } from 'lucide-react';
import { useState } from 'react';
import { NavLink } from 'react-router';
import type { ChatSummary } from '../../shared/api';
import { fetchChat, keys } from '../api/queries';
import { getActiveChat } from '../chat/chat-store';
import { ChatMenu } from './chat-menu';
import { ChatTitleInput } from './chat-title-input';

export function ChatList({ chats }: { chats: ChatSummary[] }) {
  return (
    <ul className="chat-list">
      {chats.map((chat) => (
        <ChatRow key={chat.id} chat={chat} />
      ))}
    </ul>
  );
}

function ChatRow({ chat }: { chat: ChatSummary }) {
  const client = useQueryClient();
  const prefetch = () => {
    if (!getActiveChat(chat.id))
      void client.prefetchQuery({
        queryKey: keys.chat(chat.id),
        queryFn: ({ signal }) => fetchChat(chat.id, signal),
      });
  };
  const [renaming, setRenaming] = useState(false);
  if (renaming)
    return (
      <li className="chat-row">
        <ChatTitleInput chat={chat} onDone={() => setRenaming(false)} />
      </li>
    );

  return (
    <li className="chat-row">
      <NavLink
        to={`/c/${chat.id}`}
        className="sidebar-link"
        onMouseEnter={prefetch}
        onFocus={prefetch}
      >
        {chat.pinned && <Pin size={13} className="muted" />}
        <span className="truncate">{chat.title || 'New chat'}</span>
      </NavLink>
      <ChatMenu chat={chat} onRename={() => setRenaming(true)} />
    </li>
  );
}
