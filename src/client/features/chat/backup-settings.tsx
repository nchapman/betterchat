import { LauncherButton, LauncherDialog } from '../../components/options-menu';
import { useRef, useState } from 'react';
import { DialogSections } from '../../components/dialog-sections';
import type { createAccountChatClient } from '../../api/chat';
import {
  backupSchema,
  MAX_BACKUP_BYTES,
  type ImportRequest,
  type ImportResult,
} from '../../../shared/backup';

export function BackupSettings({
  client,
  onImported,
}: {
  client: ReturnType<typeof createAccountChatClient>;
  onImported: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [section, setSection] = useState('download');
  const [pending, setPending] = useState<ImportRequest>();
  const [result, setResult] = useState<ImportResult>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function download() {
    setBusy(true);
    setError('');
    try {
      const blob = await client.backup(new AbortController().signal);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'betterchat-backup-v2.json';
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Backup download failed.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function choose(file?: File) {
    setPending(undefined);
    setResult(undefined);
    setConfirmed(false);
    setError('');
    if (!file) return;
    if (file.size > MAX_BACKUP_BYTES) {
      setError('Choose a JSON backup no larger than 8 MB.');
      return;
    }
    setBusy(true);
    try {
      const parsed = backupSchema.safeParse(JSON.parse(await file.text()));
      if (!parsed.success)
        throw new Error(
          'This is not a valid BetterChat version-1 or version-2 JSON backup. Check the version, limits, IDs, and project references.',
        );
      setPending({ requestId: crypto.randomUUID(), backup: parsed.data });
    } catch (cause) {
      setError(
        cause instanceof SyntaxError
          ? 'The selected file is not valid JSON.'
          : cause instanceof Error
            ? cause.message
            : 'Could not read backup.',
      );
    } finally {
      setBusy(false);
    }
  }
  async function restore() {
    if (!pending || !confirmed) return;
    setBusy(true);
    setError('');
    try {
      const receipt = await client.importBackup(
        pending,
        new AbortController().signal,
      );
      setResult(receipt);
      setPending(undefined);
      setConfirmed(false);
      if (fileInput.current) fileInput.current.value = '';
      try {
        await onImported();
      } catch {
        setError(
          'Import succeeded, but the history list could not refresh. Reload the page; do not import the file again.',
        );
      }
    } catch (cause) {
      setError(
        `${cause instanceof Error ? cause.message : 'Import failed.'} Retry with this same selection to recover safely; selecting the file again starts a new import.`,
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
        Backup & restore
      </LauncherButton>
      <LauncherDialog
        ref={dialog}
        className="provider-dialog"
        aria-label="Backup and restore"
      >
        <header>
          <h2>Backup and restore</h2>
          <button
            aria-label="Close backup settings"
            type="button"
            className="text-button"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </header>
        <DialogSections
          label="Backup tasks"
          value={section}
          onChange={setSection}
          sections={[
            {
              id: 'download',
              label: 'Download',
              content: (
                <section className="settings-section">
                  <h3>Download backup</h3>
                  <p>
                    Save chats, projects, recorded instructions, and supported
                    original documents.
                  </p>
                  <p className="settings-notice">
                    <strong>
                      Contains private chat and document data. Store securely.
                    </strong>{' '}
                    Passwords, sessions, and provider credentials are excluded.
                  </p>
                  <p className="settings-notice">
                    Before downloading, finish all responses and document
                    processing. Retry or delete unsuccessful documents first.
                  </p>
                  <p className="settings-meta">
                    Limits: 8 MB backup file · 64 MB expanded.
                  </p>
                  <button
                    className="primary-button"
                    type="button"
                    disabled={busy}
                    onClick={() => void download()}
                  >
                    Download JSON backup
                  </button>
                  <details className="settings-disclosure">
                    <summary>Format and size details</summary>
                    <p>
                      JSON backup v2 includes original PDF, DOCX, and XLSX
                      bytes. Binary files use base64, whose overhead counts
                      toward the 8 MB on-disk limit. Repeated answer evidence is
                      deduplicated. The expanded limit is 64 MB. Backups are not
                      unlimited or streamed. Version-1 backups remain
                      importable. For larger accounts, use an operator-managed
                      volume backup.
                    </p>
                  </details>
                </section>
              ),
            },
            {
              id: 'import',
              label: 'Import',
              content: (
                <section className="settings-section">
                  <h3>Import backup</h3>
                  <fieldset disabled={busy}>
                    <legend>Import as new copies</legend>
                    <p className="settings-notice">
                      Creates new copies. Existing chats are not overwritten.
                      IDs are remapped.
                    </p>
                    <ul>
                      <li>
                        Unfinished responses are marked failed, never resumed.
                      </li>
                      <li>
                        PDF and Office originals are queued for fresh local
                        extraction. Saved chat evidence remains historical data.
                        Check Documents and knowledge for progress.
                      </li>
                      <li>
                        Connection references are retained. Choose an authorized
                        connection if one is unavailable on this instance.
                      </li>
                    </ul>
                    <p className="settings-meta">
                      Choose a JSON backup: up to 8 MB on disk, 64 MB expanded.
                    </p>
                    <label>
                      Backup file
                      <input
                        ref={fileInput}
                        type="file"
                        accept=".json,application/json"
                        onChange={(event) =>
                          void choose(event.target.files?.[0])
                        }
                      />
                    </label>
                    {pending && (
                      <>
                        <p role="status">
                          Ready to import {pending.backup.conversations.length}{' '}
                          chats and {pending.backup.projects.length} projects.
                        </p>
                        <p>
                          {pending.backup.documents?.length ?? 0} original
                          documents are included.
                        </p>
                        <label>
                          <input
                            type="checkbox"
                            checked={confirmed}
                            onChange={(event) =>
                              setConfirmed(event.target.checked)
                            }
                          />
                          I understand this adds new copies to my account.
                        </label>
                      </>
                    )}
                    <button
                      className="primary-button"
                      type="button"
                      disabled={!pending || !confirmed}
                      onClick={() => void restore()}
                    >
                      {busy ? 'Working…' : 'Import backup'}
                    </button>
                  </fieldset>
                </section>
              ),
            },
          ]}
        />
        {busy && <p role="status">Working with your backup…</p>}
        {result && (
          <p role="status">
            Imported {result.conversationIds.length} chats and{' '}
            {result.projectIds.length} projects. Existing chats were not
            changed. {result.documentIds?.length ?? 0} documents imported.
          </p>
        )}
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
      </LauncherDialog>
    </>
  );
}
