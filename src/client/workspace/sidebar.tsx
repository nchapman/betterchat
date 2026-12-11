import { endSession } from '../api/cache';
import {
  Archive,
  FolderPlus,
  LogOut,
  Folder,
  PenSquare,
  PanelLeft,
  Search,
  Settings,
} from 'lucide-react';
import { useState, type Ref } from 'react';
import { Link, NavLink, useNavigate } from 'react-router';
import type { Project } from '../../shared/api';
import { api } from '../api/client';
import { windowChrome } from '../lib/window-chrome';
import {
  keys,
  useApiMutation,
  useChats,
  useProjects,
  useUser,
} from '../api/queries';
import { Button } from '../ui/button';
import { Menu, MenuItem, MenuContent, MenuTrigger } from '../ui/menu';
import { PromptDialog } from '../ui/prompt-dialog';
import { ChatList } from './chat-list';

export function Sidebar({
  onSearch,
  onClose,
  closeRef,
  hidden,
}: {
  onSearch: () => void;
  onClose: () => void;
  closeRef: Ref<HTMLButtonElement>;
  hidden: boolean;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const chats = useChats(showArchived).data ?? [];

  return (
    <nav
      className="sidebar"
      aria-label="Chats"
      hidden={hidden}
      id="workspace-sidebar"
    >
      <div className="sidebar-top">
        <div className="sidebar-toolbar">
          <span className="sidebar-brand">BetterChat</span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Search chats"
            title="Search chats (⌘/Ctrl K)"
            onClick={onSearch}
          >
            <Search size={16} />
          </Button>
          {/* On desktop the sidebar toggle lives in the titlebar band. */}
          {!windowChrome && (
            <Button
              ref={closeRef}
              variant="ghost"
              size="icon-sm"
              aria-label="Close sidebar"
              aria-controls="workspace-sidebar"
              aria-expanded={true}
              title="Close sidebar"
              onClick={onClose}
            >
              <PanelLeft size={16} />
            </Button>
          )}
        </div>
        <Link to="/" className="sidebar-action">
          <PenSquare size={16} /> New chat
        </Link>
      </div>

      <div className="sidebar-scroll">
        <ProjectList />
        <section className="sidebar-section">
          <h2>{showArchived ? 'Archived' : 'Recents'}</h2>
          <ChatList chats={chats} />
          {showArchived && chats.length === 0 && (
            <p className="muted empty">No archived chats.</p>
          )}
        </section>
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
    [keys.projects],
  );
  const [naming, setNaming] = useState(false);

  function createProject(name: string) {
    create.mutate(name, {
      onSuccess: (project) => {
        setNaming(false);
        void navigate(`/p/${project.id}`);
      },
    });
  }

  return (
    <section className="sidebar-section">
      <h2>
        Projects
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="New project"
          onClick={() => {
            create.reset();
            setNaming(true);
          }}
        >
          <FolderPlus size={14} />
        </Button>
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
        onClose={() => {
          if (!create.isPending) setNaming(false);
        }}
        onSubmit={createProject}
        title="New project"
        label="Project name"
        maxLength={80}
        confirmLabel={create.isPending ? 'Creating…' : 'Create'}
        busy={create.isPending}
        error={create.error}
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
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger asChild>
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
        </MenuTrigger>
        <MenuContent align="end" side="top">
          <MenuItem onSelect={() => void navigate('/settings')}>
            <Settings size={15} /> Settings
          </MenuItem>
          <MenuItem onSelect={() => void signOut()}>
            <LogOut size={15} /> Sign out
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}
