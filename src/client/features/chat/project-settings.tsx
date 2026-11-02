import { LauncherButton, LauncherDialog } from '../../components/options-menu';
import { useEffect, useRef, useState, type SubmitEvent } from 'react';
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
  const [editing, setEditing] = useState<Project | null | undefined>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [status, setStatus] = useState('');
  useEffect(() => {
    if (!dialog.current?.open) return;
    dialog.current.scrollTop = 0;
    dialog.current
      .querySelector<HTMLElement>(
        editing === undefined ? '.settings-toolbar button' : 'input[required]',
      )
      ?.focus({ preventScroll: true });
  }, [editing]);
  function cancelEditing() {
    setEditing(undefined);
    setFailure('');
    setConfirmDelete(false);
  }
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
      setEditing(undefined);
      setConfirmDelete(false);
      setStatus(`Project “${result.name}” saved.`);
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
      setEditing(undefined);
      setStatus(`Project “${editing.name}” deleted.`);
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
        onClick={() => {
          setStatus('');
          dialog.current?.showModal();
        }}
      >
        Projects
      </LauncherButton>
      <LauncherDialog
        ref={dialog}
        className="provider-dialog"
        aria-label="Projects"
        onCancel={(event) => {
          if (busy) event.preventDefault();
          else setConfirmDelete(false);
        }}
      >
        <header>
          <h2>Projects</h2>
          <button
            aria-label="Close projects"
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => {
              setConfirmDelete(false);
              dialog.current?.close();
            }}
          >
            Close
          </button>
        </header>
        <p className="settings-notice">
          Projects are private to your account. Instructions apply on the next
          send, edit, or retry; running responses keep their original
          instructions. Move every chat out before deleting a project.
        </p>
        {error && <p role="alert">{error}</p>}
        {editing === undefined ? (
          <>
            <div className="settings-toolbar">
              <button
                type="button"
                className="primary-button"
                disabled={busy}
                onClick={() => {
                  setEditing(null);
                  setFailure('');
                  setStatus('');
                  setConfirmDelete(false);
                }}
              >
                New project
              </button>
              <button
                type="button"
                className="text-button"
                aria-label="Reload projects"
                disabled={busy}
                onClick={() => {
                  setFailure('');
                  setStatus('');
                  onReload();
                }}
              >
                Refresh
              </button>
            </div>
            {!projects && !error && <p>Loading projects…</p>}
            {projects?.length === 0 && (
              <p>
                No projects yet. Create one to organize chats and their
                defaults.
              </p>
            )}
            <ul className="settings-entity-list">
              {projects?.map((project) => (
                <li key={project.id} className="settings-entity-row">
                  <strong>{project.name}</strong>
                  <div className="settings-entity-actions">
                    <button
                      type="button"
                      aria-label={`Edit project ${project.name}`}
                      disabled={busy}
                      onClick={() => {
                        setEditing(project);
                        setFailure('');
                        setStatus('');
                        setConfirmDelete(false);
                      }}
                    >
                      Edit
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <div className="settings-toolbar">
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={cancelEditing}
              >
                Back to projects
              </button>
            </div>
            <ProjectForm
              key={editing ? `${editing.id}:${editing.revision}` : 'new'}
              project={editing}
              busy={busy}
              onSave={(input) => void save(input)}
              onCancel={cancelEditing}
            />
          </>
        )}
        {editing && (
          <section className="settings-section">
            <p className="settings-notice">
              Move every chat out before deleting this project.
            </p>
            <div className="settings-entity-actions">
              {confirmDelete ? (
                <>
                  <span>Delete this empty project?</span>
                  <button
                    type="button"
                    disabled={busy}
                    className="danger-button"
                    onClick={() => void remove()}
                  >
                    Confirm project deletion
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="text-button"
                    onClick={() => setConfirmDelete(false)}
                  >
                    Cancel deletion
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  className="danger-button"
                  onClick={() => setConfirmDelete(true)}
                >
                  Delete project
                </button>
              )}
            </div>
          </section>
        )}
        {status && <p role="status">{status}</p>}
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
  onCancel,
}: {
  project: Project | null;
  busy: boolean;
  onSave: (input: ProjectInput) => void;
  onCancel: () => void;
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
        <section className="settings-section">
          <h3>Project details</h3>
          <p className="settings-meta">
            Project name is required. All other fields are optional.
          </p>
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
              rows={4}
              maxLength={8000}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
            />
          </label>
        </section>
        <section className="settings-section">
          <h3>Model defaults</h3>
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
          <div className="settings-section">
            <h3>Generation settings</h3>
            <GenerationFields value={parameters} onChange={setParameters} />
          </div>
        </section>
        <div className="settings-form-actions">
          <button type="submit" disabled={!name.trim()}>
            {busy ? 'Saving…' : 'Save project'}
          </button>
          <button type="button" className="text-button" onClick={onCancel}>
            Cancel editing
          </button>
        </div>
      </fieldset>
    </form>
  );
}
