import {
  Archive,
  Download,
  Folder,
  MoreHorizontal,
  Pencil,
  Pin,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { Link, useMatch, useNavigate } from 'react-router';
import type { ChatSummary } from '../../shared/api';
import { useDeleteChat, useProjects, useUpdateChat } from '../api/queries';
import { forgetChat } from '../chat/chat-store';
import { Button } from '../ui/button';
import { ConfirmDialog } from '../ui/confirm-dialog';
import {
  Menu,
  MenuItem,
  MenuContent,
  MenuTrigger,
  MenuLabel,
} from '../ui/menu';

export function ChatMenu({
  chat,
  onRename,
  label = 'Chat actions',
}: {
  chat: ChatSummary;
  onRename: () => void;
  label?: string;
}) {
  const update = useUpdateChat();
  const remove = useDeleteChat();
  const projects = useProjects().data ?? [];
  const project = projects.find((p) => p.id === chat.projectId);
  const navigate = useNavigate();
  const isOpen = useMatch(`/c/${chat.id}`);
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);

  function deleteChat() {
    forgetChat(chat.id);
    remove.mutate(chat.id);
    if (isOpen) void navigate('/');
  }

  return (
    <div className="chat-menu">
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            title={label}
          >
            <MoreHorizontal size={15} />
          </Button>
        </MenuTrigger>
        <MenuContent>
          <MenuItem onSelect={onRename}>
            <Pencil size={15} /> Rename
          </MenuItem>
          <MenuItem
            onSelect={() =>
              update.mutate({ id: chat.id, pinned: !chat.pinned })
            }
          >
            <Pin size={15} /> {chat.pinned ? 'Unpin' : 'Pin'}
          </MenuItem>
          <MenuItem
            onSelect={() =>
              update.mutate({ id: chat.id, archived: !chat.archived })
            }
          >
            <Archive size={15} /> {chat.archived ? 'Unarchive' : 'Archive'}
          </MenuItem>
          {project && (
            <MenuItem asChild>
              <Link to={`/p/${project.id}`}>
                <Folder size={15} aria-hidden="true" /> Open project
              </Link>
            </MenuItem>
          )}
          {projects.length > 0 && <MenuLabel>Move to project</MenuLabel>}
          {projects.map((project) => (
            <MenuItem
              key={project.id}
              onSelect={() =>
                update.mutate({
                  id: chat.id,
                  projectId: chat.projectId === project.id ? null : project.id,
                })
              }
            >
              <span aria-hidden="true" className="w-3 shrink-0">
                {chat.projectId === project.id ? '✓' : ''}
              </span>
              {project.name}
            </MenuItem>
          ))}
          <MenuItem asChild>
            <a href={`/api/chats/${chat.id}/export`} download>
              <Download size={15} /> Export as Markdown
            </a>
          </MenuItem>
          <MenuItem
            variant="danger"
            onSelect={() => {
              setConfirming(true);
            }}
          >
            <Trash2 size={15} /> Delete
          </MenuItem>
        </MenuContent>
      </Menu>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          deleteChat();
        }}
        title={`Delete “${chat.title || 'New chat'}”?`}
        description="This cannot be undone."
      />
    </div>
  );
}
