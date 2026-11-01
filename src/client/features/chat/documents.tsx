import { useEffect, useRef, useState } from 'react';
import type { createAccountChatClient } from '../../api/chat';
import type { Conversation } from '../../../shared/chat';
import {
  MAX_DOCUMENT_BYTES,
  TEXT_EXTENSIONS,
  type DocumentInfo,
  type DocumentContext,
  type DocumentQuery,
} from '../../../shared/documents';
type Client = ReturnType<typeof createAccountChatClient>;
export function DocumentSources({ value }: { value: DocumentContext }) {
  return (
    <section className="project-context" aria-label="Document evidence">
      <p>
        Query: {value.query || '(beginning of files)'}.{' '}
        {value.limited
          ? 'Only selected matching excerpts are included, not full files.'
          : 'All extracted chunks are included.'}
      </p>
      {value.sources.map((source, index) => (
        <details key={index}>
          <summary>
            {source.name} · lines {source.startLine}–{source.endLine}
          </summary>
          <pre>{source.text}</pre>
          <p>File SHA-256: {source.sha256}</p>
        </details>
      ))}
      {!value.sources.length && (
        <p>No matching excerpts. Try other keywords or an empty query.</p>
      )}
    </section>
  );
}
export function Documents({
  client,
  conversation,
  onChange,
}: {
  client: Client;
  conversation: Conversation;
  onChange: (state: Conversation) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    request = useRef<AbortController>(null),
    picker = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<DocumentInfo[]>([]),
    [state, setState] = useState<Conversation>();
  const [selected, setSelected] = useState<string[]>([]),
    [query, setQuery] = useState(''),
    [file, setFile] = useState<File | null>(null),
    [inProject, setInProject] = useState(false);
  const [preview, setPreview] = useState<DocumentContext>(),
    [previewInput, setPreviewInput] = useState<DocumentQuery>(),
    [approved, setApproved] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => () => request.current?.abort(), []);
  async function run(work: (signal: AbortSignal) => Promise<void>) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      await work(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          (cause instanceof Error
            ? cause.message
            : 'Document request failed.') +
            ' Reload documents to confirm saved changes before retrying.',
        );
    } finally {
      if (request.current === controller) setBusy(false);
    }
  }
  async function load(signal: AbortSignal) {
    const [library, latest] = await Promise.all([
      client.documents(signal),
      client.get(conversation.id, signal),
    ]);
    if (signal.aborted) return;
    setFiles(library);
    setState(latest);
    onChange(latest);
    setSelected((ids) =>
      ids.filter((id) => library.some((item) => item.id === id)),
    );
    setPreview(undefined);
    setPreviewInput(undefined);
    setApproved(false);
  }
  function invalidate() {
    setPreview(undefined);
    setPreviewInput(undefined);
    setApproved(false);
  }
  async function save(signal: AbortSignal, clear = false) {
    if (!state || (!clear && !previewInput)) return;
    const latest = await client.get(state.id, signal);
    if (
      JSON.stringify(latest.documentSources ?? null) !==
      JSON.stringify(state.documentSources ?? null)
    )
      throw new Error('Document selection changed in another client.');
    const saved = await client.updateDocuments(
      state.id,
      latest.revision,
      clear ? null : previewInput!,
      signal,
    );
    if (signal.aborted) return;
    setState(saved);
    onChange(saved);
    setApproved(false);
  }
  return (
    <>
      <button
        type="button"
        className="text-button"
        onClick={() => {
          dialog.current?.showModal();
          void run(load);
        }}
      >
        Documents and knowledge
      </button>
      <dialog
        ref={dialog}
        className="provider-dialog"
        aria-label="Documents and knowledge"
        onClose={() => request.current?.abort()}
      >
        <header>
          <h2>Documents and knowledge</h2>
          <button
            type="button"
            className="text-button"
            onClick={() => dialog.current?.close()}
          >
            Close documents
          </button>
        </header>
        <p>
          Private reusable UTF-8 text, Markdown, CSV, and code files. Up to 20
          files, 128,000 bytes each. PDF, Office, OCR, and images are not
          supported yet. Extraction and keyword matching stay on this server; no
          embeddings service is contacted.
        </p>
        <p>
          Only approved excerpts go to the model on future sends. They remain
          copied into chat context and the latest run even if you delete the
          original file. Remove active document context to stop future
          inclusion; delete the chat to remove its saved copies.
        </p>
        <button type="button" disabled={busy} onClick={() => void run(load)}>
          Reload documents
        </button>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!file) return;
            void run(async (signal) => {
              if (file.size > MAX_DOCUMENT_BYTES)
                throw new Error('File exceeds 128,000 bytes.');
              const added = await client.uploadDocument(
                file,
                inProject ? (state?.projectId ?? null) : null,
                signal,
              );
              await load(signal);
              if (signal.aborted) return;
              setFile(null);
              if (picker.current) picker.current.value = '';
              setSelected((ids) =>
                ids.includes(added.id) ? ids : [...ids.slice(0, 4), added.id],
              );
            });
          }}
        >
          <fieldset disabled={busy || !state}>
            <legend>Upload a document</legend>
            <label>
              Document file
              <input
                ref={picker}
                type="file"
                accept={TEXT_EXTENSIONS.map((ext) => '.' + ext).join(',')}
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              />
            </label>
            {state?.projectId && (
              <label>
                <input
                  type="checkbox"
                  checked={inProject}
                  onChange={(event) => setInProject(event.target.checked)}
                />
                Associate upload with this chat’s project
              </label>
            )}
            <button type="submit" disabled={!file}>
              Upload document
            </button>
          </fieldset>
        </form>
        <fieldset disabled={busy || !state}>
          <legend>Private document library</legend>
          {!files.length && <p>No documents uploaded.</p>}
          {files.map((document) => (
            <section key={document.id} aria-label={document.name}>
              <label>
                <input
                  type="checkbox"
                  checked={selected.includes(document.id)}
                  disabled={
                    !selected.includes(document.id) && selected.length >= 5
                  }
                  onChange={(event) => {
                    setSelected((ids) =>
                      event.target.checked
                        ? [...ids, document.id]
                        : ids.filter((id) => id !== document.id),
                    );
                    invalidate();
                  }}
                />
                Select {document.name}
              </label>
              <p>
                {document.bytes} bytes ·{' '}
                {document.projectId ? 'project-associated' : 'account library'}{' '}
                · {document.createdAt}
              </p>
              <button
                type="button"
                onClick={() =>
                  void run(async (signal) => {
                    const blob = await client.downloadDocument(
                      document.id,
                      signal,
                    );
                    const url = URL.createObjectURL(blob),
                      link = window.document.createElement('a');
                    link.href = url;
                    link.download = document.name;
                    window.document.body.append(link);
                    link.click();
                    link.remove();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                  })
                }
              >
                Download {document.name}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (
                    window.confirm(
                      `Delete ${document.name} from the library? Saved chat excerpts will remain.`,
                    )
                  )
                    void run(async (signal) => {
                      await client.deleteDocument(document.id, signal);
                      await load(signal);
                    });
                }}
              >
                Delete {document.name}
              </button>
            </section>
          ))}
          <label>
            Find document excerpts
            <input
              maxLength={200}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                invalidate();
              }}
            />
          </label>
          <p>
            Choose up to five files. Keyword matching ranks chunks containing
            your terms; blank selects the beginning of files. At most eight
            1,800-character excerpts are included.
          </p>
          <button
            type="button"
            disabled={!selected.length}
            onClick={() =>
              void run(async (signal) => {
                const input = { documentIds: selected, query };
                const found = await client.retrieveDocuments(input, signal);
                if (signal.aborted) return;
                setPreview(found);
                setPreviewInput(input);
                setApproved(false);
              })
            }
          >
            Preview excerpts
          </button>
        </fieldset>
        {preview && (
          <section aria-label="Document preview">
            <DocumentSources value={preview} />
            <label>
              <input
                type="checkbox"
                disabled={busy}
                checked={approved}
                onChange={(event) => setApproved(event.target.checked)}
              />
              Store these excerpts and send them to this chat’s model
            </label>
            <button
              type="button"
              disabled={
                busy ||
                !approved ||
                !preview.sources.length ||
                conversation.run?.status === 'running'
              }
              onClick={() => void run((signal) => save(signal))}
            >
              Use document excerpts
            </button>
          </section>
        )}
        {state?.documentSources ? (
          <section aria-label="Active document context">
            <h3>Included in future requests</h3>
            <DocumentSources value={state.documentSources} />
            <button
              type="button"
              disabled={busy || conversation.run?.status === 'running'}
              onClick={() => void run((signal) => save(signal, true))}
            >
              Remove document context
            </button>
          </section>
        ) : (
          state && <p>No document excerpts are included in future requests.</p>
        )}
        {busy && <p role="status">Working with documents…</p>}
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
      </dialog>
    </>
  );
}
