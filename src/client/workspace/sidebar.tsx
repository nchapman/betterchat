import { endSession } from '../api/cache';
import {
  Archive,
  FolderPlus,
  LogOut,
  Folder,
  PenSquare,
  Search,
  Settings,
} from 'lucide-react';
import { useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router';
import type { Project } from '../../shared/api';
import { api } from '../api/client';
import { useApiMutation, useChats, useProjects, useUser } from '../api/queries';
import {
  Popover,
  MenuItem,
  PopoverContent,
  PopoverTrigger,
} from '../ui/popover';
import { PromptDialog } from '../ui/prompt-dialog';
import { ChatList } from './chat-list';

export function Sidebar({ onSearch }: { onSearch: () => void }) {
  const [showArchived, setShowArchived] = useState(false);
  const chats = useChats(showArchived).data ?? [];

  return (
    <nav className="sidebar" aria-label="Chats">
      <div className="sidebar-top">
        <Link to="/" className="sidebar-action">
          <PenSquare size={16} /> New chat
        </Link>
        <button type="button" className="sidebar-action" onClick={onSearch}>
          <Search size={16} /> Search <kbd>⌘K</kbd>
        </button>
      </div>

      <div className="sidebar-scroll">
        <ProjectList />
        {showArchived ? (
          <section className="sidebar-section">
            <h2>Archived</h2>
            <ChatList chats={chats} />
            {chats.length === 0 && (
              <p className="muted empty">No archived chats.</p>
            )}
          </section>
        ) : (
          <ChatList chats={chats} grouped />
        )}
        <button
          type="button"
          className="sidebar-link subtle"
          onClick={() => setShowArchived(!showArchived)}
        >
          <Archive size={15} />{' '}
          {showArchived ? 'Back to chats' : 'Archived chats'}
        </button>
      </div>

      <AccountMenu />
    </nav>
  );
}

function ProjectList() {
  const projects = useProjects().data ?? [];
  const navigate = useNavigate();
  const create = useApiMutation(
    (name: string) =>
      api<Project>('/projects', { method: 'POST', json: { name } }),
    [['projects']],
  );
  const [naming, setNaming] = useState(false);

  async function createProject(name: string) {
    const project = await create.mutateAsync(name);
    setNaming(false);
    void navigate(`/p/${project.id}/settings`);
  }

  return (
    <section className="sidebar-section">
      <h2>
        Projects
        <button
          type="button"
          className="icon-button small"
          aria-label="New project"
          onClick={() => setNaming(true)}
        >
          <FolderPlus size={14} />
        </button>
      </h2>
      {projects.map((project) => (
        <NavLink
          key={project.id}
          to={`/p/${project.id}`}
          className="sidebar-link"
        >
          <Folder size={15} /> <span className="truncate">{project.name}</span>
        </NavLink>
      ))}
      <PromptDialog
        open={naming}
        onClose={() => setNaming(false)}
        onSubmit={(name) => void createProject(name)}
        title="New project"
        label="Project name"
        confirmLabel="Create"
        busy={create.isPending}
      />
    </section>
  );
}

function AccountMenu() {
  const user = useUser();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  async function signOut() {
    await api('/logout', { method: 'POST' });
    endSession();
  }

  return (
    <div className="account-menu">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="popover-trigger"
            aria-label="Account menu"
          >
            <span className="avatar">
              {user.displayName.slice(0, 1).toUpperCase()}
            </span>
            <span className="truncate">{user.displayName}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" side="top" className="w-56 p-1">
          <div role="menu">
            <MenuItem
              onSelect={() => {
                setOpen(false);
                void navigate('/settings');
              }}
            >
              <Settings size={15} /> Settings
            </MenuItem>
            <MenuItem
              onSelect={() => {
                setOpen(false);
                void signOut();
              }}
            >
              <LogOut size={15} /> Sign out
            </MenuItem>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
