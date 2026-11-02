import { LauncherButton, LauncherDialog } from '../../components/options-menu';
import { useRef, useState, type SubmitEvent } from 'react';
import type { Project, ProjectInput } from '../../../shared/projects';
import type { createAccountChatClient } from '../../api/chat';

import { GenerationFields } from './generation-fields';
import type { GenerationParameters } from '../../../shared/context';

type Props = {
  client: ReturnType<typeof createAccountChatClient>;
  projects: Project[] | undefined;
  error: string;
  onReload: () => void;
  onSaved: (project: Project) => void;
  onDeleted: (id: string) => void;
};
export function ProjectSettings({
  client,
  projects,
  error,
  onReload,
  onSaved,
  onDeleted,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [editing, setEditing] = useState<Project | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  async function save(input: ProjectInput) {
    setBusy(true);
    setFailure('');
    try {
      const result = await client.saveProject(
        input,
        new AbortController().signal,
        editing?.id,
      );
      onSaved(result);
      setEditing(result);
    } catch (cause) {
      setFailure(
        cause instanceof Error ? cause.message : 'Project could not be saved.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!editing) return;
    setBusy(true);
    setFailure('');
    try {
      await client.deleteProject(editing.id, new AbortController().signal);
      onDeleted(editing.id);
      setEditing(null);
      setConfirmDelete(false);
    } catch (cause) {
      setFailure(
        cause instanceof Error
          ? cause.message
          : 'Project could not be deleted.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <LauncherButton
        type="button"
        className="text-button"
        onClick={() => dialog.current?.showModal()}
      >
        Projects
      </LauncherButton>
      <LauncherDialog
        ref={dialog}
        className="provider-dialog"
        aria-label="Projects"
      >
        <header>
          <h2>Projects</h2>
          <button
            aria-label="Close projects"
            type="button"
            className="text-button"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </header>
        <p className="field-help">
          Projects are private to your account. Instructions apply on the next
          send, edit, or retry; running responses keep their original
          instructions. Move every chat out before deleting a project.
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setEditing(null);
            setFailure('');
            setConfirmDelete(false);
          }}
        >
          New project
        </button>
        <button
          type="button"
          className="text-button"
          disabled={busy}
          onClick={() => {
            setEditing(null);
            setFailure('');
            setConfirmDelete(false);
            onReload();
          }}
        >
          Reload projects
        </button>
        {error && <p role="alert">{error}</p>}
        {!projects && !error && <p>Loading projects…</p>}
        <ul>
          {projects?.map((project) => (
            <li key={project.id}>
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() => {
                  setEditing(project);
                  setFailure('');
                  setConfirmDelete(false);
                }}
              >
                Edit project {project.name}
              </button>
            </li>
          ))}
        </ul>
        <ProjectForm
          key={editing ? `${editing.id}:${editing.revision}` : 'new'}
          project={editing}
          busy={busy}
          onSave={(input) => void save(input)}
        />
        {editing && (
          <div className="chat-actions">
            {confirmDelete ? (
              <>
                <span>Delete this empty project?</span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void remove()}
                >
                  Confirm project deletion
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmDelete(false)}
                >
                  Cancel deletion
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmDelete(true)}
              >
                Delete project
              </button>
            )}
          </div>
        )}
        {failure && (
          <p role="alert" className="error-message">
            {failure}
          </p>
        )}
      </LauncherDialog>
    </>
  );
}
function ProjectForm({
  project,
  busy,
  onSave,
}: {
  project: Project | null;
  busy: boolean;
  onSave: (input: ProjectInput) => void;
}) {
  const [name, setName] = useState(project?.name ?? '');
  const [instructions, setInstructions] = useState(project?.instructions ?? '');
  const [model, setModel] = useState(project?.model ?? '');
  const [parameters, setParameters] = useState<GenerationParameters>(
    project?.parameters ?? {},
  );
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    onSave({
      name,
      instructions,
      model,
      parameters,
      ...(project ? { revision: project.revision } : {}),
    });
  }
  return (
    <form onSubmit={submit}>
      <fieldset disabled={busy}>
        <legend>{project ? 'Edit project' : 'Create project'}</legend>
        <label>
          Project name
          <input
            required
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          Project instructions
          <textarea
            rows={6}
            maxLength={8000}
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
          />
        </label>
        <label>
          Default model ID
          <input
            maxLength={200}
            value={model}
            onChange={(event) => setModel(event.target.value)}
          />
        </label>
        <p className="field-help">
          Optional model ID, not a connection. New chats inherit this ID; the
          chat's model picker overrides it. Leave blank for the selected
          connection's default.
        </p>
        <GenerationFields value={parameters} onChange={setParameters} />
        <button type="submit" disabled={!name.trim()}>
          {busy ? 'Saving…' : 'Save project'}
        </button>
      </fieldset>
    </form>
  );
}
