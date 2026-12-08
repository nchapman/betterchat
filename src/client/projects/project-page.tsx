import { FileText, Trash2, Upload } from 'lucide-react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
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

/** Shown above the composer in a project's new chat. */
export function ProjectIntro({ project }: { project: Project }) {
  const chats = (useChats().data ?? []).filter(
    (chat) => chat.projectId === project.id,
  );
  return (
    <div className="project-intro">
      <h1 className="greeting">{project.name}</h1>
      <Link to={`/p/${project.id}/settings`} className="muted">
        Project settings and files
      </Link>
      {chats.length > 0 && (
        <ul className="project-chats">
          {chats.map((chat) => (
            <li key={chat.id}>
              <Link to={`/c/${chat.id}`}>{chat.title || 'New chat'}</Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** `/p/:projectId/settings`: name, instructions, default model, and files. */
export function ProjectPage() {
  const { projectId = '' } = useParams();
  const projects = useProjects();
  const project = projects.data?.find((p) => p.id === projectId);
  if (projects.isPending) return null;
  if (!project) return <Navigate to="/" replace />;
  return (
    <div className="page">
      <h1>{project.name}</h1>
      <section className="settings-section">
        <ProjectForm key={project.id} project={project} />
      </section>
      <ProjectFiles projectId={project.id} />
      <DeleteProject project={project} />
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
        hint="Added to every chat in this project."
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
      </div>
      <FormStatus error={save.error} success={save.isSuccess && 'Saved.'} />
      <div>
        <Button type="submit" disabled={save.isPending}>
          Save
        </Button>
      </div>
    </form>
  );
}

function ProjectFiles({ projectId }: { projectId: string }) {
  const files = useProjectFiles(projectId).data ?? [];
  const input = useRef<HTMLInputElement>(null);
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
    <section className="settings-section">
      <h2>Files</h2>
      <p className="muted">Chats in this project can draw on these files.</p>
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
              onClick={() => remove.mutate(file.id)}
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
          upload.mutate([...(event.target.files ?? [])]);
          event.target.value = '';
        }}
      />
      <FormStatus error={upload.error ?? remove.error} />
      <Button
        variant="secondary"
        disabled={upload.isPending}
        onClick={() => input.current?.click()}
      >
        <Upload size={15} /> {upload.isPending ? 'Uploading…' : 'Upload files'}
      </Button>
    </section>
  );
}

function DeleteProject({ project }: { project: Project }) {
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const remove = useApiMutation(
    () => api(`/projects/${project.id}`, { method: 'DELETE' }),
    [keys.projects, ['chats']],
  );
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
          remove.mutate(undefined, { onSuccess: () => void navigate('/') });
        }}
        title={`Delete project “${project.name}”?`}
        description="Deletes the project and its files. Its chats are kept."
        busy={remove.isPending}
      />
    </section>
  );
}
