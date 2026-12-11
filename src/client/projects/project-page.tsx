import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ChevronRight,
  FileText,
  Folder,
  MessageSquare,
  PenSquare,
  Settings,
  Trash2,
  Upload,
} from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import {
  Link,
  Outlet,
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
} from 'react-router';
import type { FileInfo, ModelRef, Project } from '../../shared/api';
import { api } from '../api/client';
import {
  keys,
  useApiMutation,
  useChats,
  useProjectFiles,
  useProjects,
} from '../api/queries';
import { ModelPicker } from '../chat/model-picker';
import { FileLink } from '../lib/files';
import { Button } from '../ui/button';
import { Field, FormStatus, TextAreaField } from '../ui/form';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { formValues } from '../lib/form-values';

const chatDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

/** Resolve the same project for the overview, settings, and new chat. */
export function ProjectRoute() {
  const { projectId } = useParams();
  const projects = useProjects();
  const project = projects.data?.find((p) => p.id === projectId);
  if (project) return <Outlet context={project} />;
  if (projects.isPending) {
    return (
      <p className="page-message muted" role="status">
        Loading project…
      </p>
    );
  }
  return (
    <div className="page project-page">
      <h1>
        {projects.isError ? 'Could not load project' : 'Project not found'}
      </h1>
      <p className="muted">
        {projects.isError
          ? 'Try loading the project again.'
          : 'This project may have been deleted or is not available to your account.'}
      </p>
      <div className="project-actions">
        {projects.isError && (
          <Button
            onClick={() => void projects.refetch()}
            disabled={projects.isFetching}
          >
            Try again
          </Button>
        )}
        <Button asChild variant="secondary">
          <Link to="/">Go to new chat</Link>
        </Button>
      </div>
    </div>
  );
}

export function ProjectOverview() {
  const project = useOutletContext<Project>();
  const root = `/p/${project.id}`;
  return (
    <div className="page project-page">
      <header className="project-header">
        <div className="project-identity">
          <span className="project-icon">
            <Folder size={22} aria-hidden="true" />
          </span>
          <div className="project-heading">
            <p className="project-kicker">Project</p>
            <h1>{project.name}</h1>
          </div>
        </div>
        <div className="project-actions">
          <Button asChild variant="secondary">
            <Link to={`${root}/settings`}>
              <Settings size={16} aria-hidden="true" /> Project settings
            </Link>
          </Button>
          <Button asChild>
            <Link to={`${root}/new`}>
              <PenSquare size={16} aria-hidden="true" /> New chat
            </Link>
          </Button>
        </div>
      </header>
      <div className="project-panels">
        <ProjectChats projectId={project.id} />
        <ProjectFiles key={project.id} projectId={project.id} />
      </div>
    </div>
  );
}

function ProjectChats({ projectId }: { projectId: string }) {
  const query = useChats();
  const chats = query.data?.filter((chat) => chat.projectId === projectId);
  return (
    <section className="project-panel" aria-labelledby="project-chats-heading">
      <h2 id="project-chats-heading">Chats</h2>
      {chats?.length ? (
        <ul className="project-chats">
          {chats.map((chat) => (
            <li key={chat.id}>
              <Link to={`/c/${chat.id}`}>
                <MessageSquare size={16} aria-hidden="true" />
                <span className="project-chat-title">
                  {chat.title || 'New chat'}
                </span>
                <time dateTime={new Date(chat.updatedAt).toISOString()}>
                  {chatDate.format(chat.updatedAt)}
                </time>
                <ChevronRight size={15} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      ) : query.isPending ? (
        <p className="muted" role="status">
          Loading chats…
        </p>
      ) : query.isError ? (
        <FormStatus error={query.error} />
      ) : (
        <div className="project-empty">
          <p>No chats yet.</p>
          <p className="muted">
            Start a new chat to use this project’s instructions and files.
          </p>
        </div>
      )}
    </section>
  );
}

export function ProjectSettings() {
  const project = useOutletContext<Project>();
  return (
    <div className="page project-page">
      <header className="project-header">
        <div className="project-heading">
          <p className="project-kicker">{project.name}</p>
          <h1>Project settings</h1>
        </div>
        <Button asChild variant="secondary">
          <Link to={`/p/${project.id}`}>
            <ArrowLeft size={16} aria-hidden="true" /> Back to project
          </Link>
        </Button>
      </header>
      <div className="settings-panel">
        <section
          className="settings-section"
          aria-labelledby="project-details-heading"
        >
          <h2 id="project-details-heading">Details</h2>
          <ProjectForm key={project.id} project={project} />
        </section>
        <DeleteProject key={project.id} project={project} />
      </div>
    </div>
  );
}

function ProjectForm({ project }: { project: Project }) {
  const [model, setModel] = useState<ModelRef | null>(
    project.providerId && project.modelId
      ? { providerId: project.providerId, modelId: project.modelId }
      : null,
  );
  const save = useApiMutation(
    (input: Partial<Project>) =>
      api<Project>(`/projects/${project.id}`, { method: 'PATCH', json: input }),
    [keys.projects],
  );

  const modelLabelId = useId();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { name = '', instructions = '' } = formValues(event.currentTarget);
    save.mutate({
      name,
      instructions,
      providerId: model?.providerId ?? null,
      modelId: model?.modelId ?? null,
    });
  }

  return (
    <form className="settings-form" onSubmit={onSubmit}>
      <Field
        label="Name"
        name="name"
        defaultValue={project.name}
        required
        maxLength={80}
      />
      <TextAreaField
        label="Instructions"
        name="instructions"
        defaultValue={project.instructions}
        hint="Added to every chat in this project. Use this for shared context or guidance."
        maxLength={20_000}
      />
      {/* The picker labels itself; this names the picker-plus-Clear group. */}
      <div className="field" role="group" aria-labelledby={modelLabelId}>
        <span id={modelLabelId} className="field-label">
          Default model
        </span>
        <div className="row">
          <ModelPicker value={model} onChange={setModel} />
          {model && (
            <Button variant="secondary" onClick={() => setModel(null)}>
              Clear
            </Button>
          )}
        </div>
        <p className="field-hint">
          If no model is set, new chats use your usual model.
        </p>
      </div>
      <div className="project-actions">
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save changes'}
        </Button>
        <FormStatus
          error={save.error}
          success={save.isSuccess && 'Changes saved.'}
        />
      </div>
    </form>
  );
}

function ProjectFiles({ projectId }: { projectId: string }) {
  const query = useProjectFiles(projectId);
  const files = query.data ?? [];
  const input = useRef<HTMLInputElement>(null);
  const [deleting, setDeleting] = useState<FileInfo | null>(null);
  const upload = useApiMutation(
    async (list: File[]) => {
      for (const file of list) {
        const form = new FormData();
        form.set('file', file);
        form.set('projectId', projectId);
        await api<FileInfo>('/files', { method: 'POST', body: form });
      }
    },
    [keys.projectFiles(projectId)],
  );
  const remove = useApiMutation(
    (id: string) => api(`/files/${id}`, { method: 'DELETE' }),
    [keys.projectFiles(projectId)],
  );

  return (
    <section className="project-panel" aria-labelledby="project-files-heading">
      <div className="project-panel-heading">
        <div>
          <h2 id="project-files-heading">Files</h2>
          <p className="muted">
            Chats in this project can draw on these files.
          </p>
        </div>
        <Button
          variant="secondary"
          disabled={upload.isPending}
          onClick={() => input.current?.click()}
        >
          <Upload size={15} aria-hidden="true" />{' '}
          {upload.isPending ? 'Uploading…' : 'Upload files'}
        </Button>
      </div>
      {query.isPending && (
        <p className="muted" role="status">
          Loading files…
        </p>
      )}
      {query.isSuccess && !files.length && (
        <p className="project-empty muted">No files yet.</p>
      )}
      <ul className="item-list">
        {files.map((file) => (
          <li key={file.id}>
            <FileText size={15} />
            <FileLink
              path={`/api/files/${file.id}`}
              filename={file.name}
              className="truncate"
            >
              {file.name}
            </FileLink>
            {!file.hasText && <span className="muted">no text</span>}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Delete ${file.name}`}
              disabled={remove.isPending}
              onClick={() => setDeleting(file)}
            >
              <Trash2 size={14} />
            </Button>
          </li>
        ))}
      </ul>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="Upload project files"
        onChange={(event) => {
          const selected = Array.from(event.target.files ?? []);
          if (selected.length) {
            upload.mutate(selected, { onError: () => void query.refetch() });
          }
          event.target.value = '';
        }}
      />
      <FormStatus error={upload.error ?? remove.error ?? query.error} />
      {deleting && (
        <ConfirmDialog
          open
          onClose={() => setDeleting(null)}
          onConfirm={() => {
            remove.mutate(deleting.id);
            setDeleting(null);
          }}
          title={`Delete “${deleting.name}”?`}
          description="This file will no longer be available to chats in this project."
        />
      )}
    </section>
  );
}

function DeleteProject({ project }: { project: Project }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const client = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const remove = useMutation({
    mutationFn: () => api(`/projects/${project.id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      // Refreshing the project list first would replace this screen with
      // "Project not found" before we can take the user back to a new chat.
      if (window.location.pathname === pathname) {
        await navigate('/', { replace: true });
      }
      await Promise.all([
        client.invalidateQueries({ queryKey: keys.projects }),
        client.invalidateQueries({ queryKey: ['chats'] }),
      ]);
    },
  });
  return (
    <section className="settings-section">
      <h2>Delete project</h2>
      <p className="muted">
        Deletes the project and its files. Its chats are kept.
      </p>
      <FormStatus error={remove.error} />
      <Button variant="destructive" onClick={() => setConfirming(true)}>
        Delete project
      </Button>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          remove.mutate();
        }}
        title={`Delete project “${project.name}”?`}
        description="Deletes the project and its files. Its chats are kept."
        busy={remove.isPending}
      />
    </section>
  );
}
