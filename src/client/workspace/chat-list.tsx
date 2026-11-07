import { useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal, Pin } from 'lucide-react';
import { useState } from 'react';
import { NavLink, useMatch, useNavigate } from 'react-router';
import type { ChatSummary } from '../../shared/api';
import {
  fetchChat,
  keys,
  useDeleteChat,
  useProjects,
  useUpdateChat,
} from '../api/queries';
import { forgetChat, getActiveChat } from '../chat/chat-store';
import { MenuItem, Popover } from '../ui/popover';

const DAY = 24 * 60 * 60 * 1000;

function groupByDate(chats: ChatSummary[]) {
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const groups: [string, ChatSummary[]][] = [
    ['Pinned', []],
    ['Today', []],
    ['Previous 7 days', []],
    ['Older', []],
  ];
  for (const chat of chats) {
    const index = chat.pinned
      ? 0
      : chat.updatedAt >= startOfToday
        ? 1
        : chat.updatedAt >= startOfToday - 7 * DAY
          ? 2
          : 3;
    groups[index]![1].push(chat);
  }
  return groups.filter(([, list]) => list.length > 0);
}

export function ChatList({
  chats,
  grouped = false,
}: {
  chats: ChatSummary[];
  grouped?: boolean;
}) {
  if (!grouped) return <ChatRows chats={chats} />;
  return (
    <>
      {groupByDate(chats).map(([title, list]) => (
        <section key={title} className="sidebar-section">
          <h2>{title}</h2>
          <ChatRows chats={list} />
        </section>
      ))}
    </>
  );
}

function ChatRows({ chats }: { chats: ChatSummary[] }) {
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
  const update = useUpdateChat();

  if (renaming)
    return (
      <li className="chat-row">
        <form
          className="rename-form"
          onSubmit={(event) => {
            event.preventDefault();
            const title = new FormData(event.currentTarget).get('title');
            update.mutate({ id: chat.id, title: String(title ?? '') });
            setRenaming(false);
          }}
        >
          <input
            className="input"
            name="title"
            aria-label="Chat title"
            defaultValue={chat.title}
            autoFocus
            onBlur={(event) => event.currentTarget.form?.requestSubmit()}
            onKeyDown={(event) => event.key === 'Escape' && setRenaming(false)}
          />
        </form>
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

function ChatMenu({
  chat,
  onRename,
}: {
  chat: ChatSummary;
  onRename: () => void;
}) {
  const update = useUpdateChat();
  const remove = useDeleteChat();
  const projects = useProjects().data ?? [];
  const navigate = useNavigate();
  const isOpen = useMatch(`/c/${chat.id}`);

  function deleteChat() {
    if (
      !window.confirm(
        `Delete “${chat.title || 'New chat'}”? This cannot be undone.`,
      )
    )
      return;
    forgetChat(chat.id);
    remove.mutate(chat.id);
    if (isOpen) void navigate('/');
  }

  return (
    <Popover
      label="Chat actions"
      className="chat-menu"
      align="end"
      trigger={<MoreHorizontal size={15} />}
    >
      {(close) => {
        const run = (action: () => void) => () => {
          close();
          action();
        };
        return (
          <div role="menu">
            <MenuItem onSelect={run(onRename)}>Rename</MenuItem>
            <MenuItem
              onSelect={run(() =>
                update.mutate({ id: chat.id, pinned: !chat.pinned }),
              )}
            >
              {chat.pinned ? 'Unpin' : 'Pin'}
            </MenuItem>
            <MenuItem
              onSelect={run(() =>
                update.mutate({ id: chat.id, archived: !chat.archived }),
              )}
            >
              {chat.archived ? 'Unarchive' : 'Archive'}
            </MenuItem>
            {projects.length > 0 && (
              <div className="menu-label">Move to project</div>
            )}
            {projects.map((project) => (
              <MenuItem
                key={project.id}
                onSelect={run(() =>
                  update.mutate({
                    id: chat.id,
                    projectId:
                      chat.projectId === project.id ? null : project.id,
                  }),
                )}
              >
                {chat.projectId === project.id ? '✓ ' : ''}
                {project.name}
              </MenuItem>
            ))}
            <a
              className="menu-item"
              href={`/api/chats/${chat.id}/export`}
              download
              onClick={close}
            >
              Export as Markdown
            </a>
            <MenuItem danger onSelect={run(deleteChat)}>
              Delete
            </MenuItem>
          </div>
        );
      }}
    </Popover>
  );
}
