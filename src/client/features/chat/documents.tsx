import { LauncherButton, LauncherDialog } from '../../components/options-menu';
import { VisionImages } from './vision-images';
import { useEffect, useRef, useState } from 'react';
import { restoreDialogFocus } from '../../platform/dialog';
import type { createAccountChatClient } from '../../api/chat';
import type { Conversation } from '../../../shared/chat';
import {
  MAX_DOCUMENT_BYTES,
  MAX_TEXT_DOCUMENT_BYTES,
  TEXT_EXTENSIONS,
  SUPPORTED_DOCUMENT_EXTENSIONS,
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
            {source.name} · extracted lines {source.startLine}–{source.endLine}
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
    picker = useRef<HTMLInputElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [imagePreview, setImagePreview] = useState<{
    id: string;
    name: string;
    url: string;
  }>();
  useEffect(
    () => () => {
      if (imagePreview) URL.revokeObjectURL(imagePreview.url);
    },
    [imagePreview],
  );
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
  useEffect(() => {
    if (
      !open ||
      !files.some((file) => ['queued', 'processing'].includes(file.status))
    )
      return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void client.documents(controller.signal).then(
        (library) => {
          if (!controller.signal.aborted) setFiles(library);
        },
        () => {
          if (!controller.signal.aborted)
            setError(
              'Processing status could not be refreshed. Reload documents to retry.',
            );
        },
      );
    }, 1500);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, files, client]);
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
    setImagePreview((current) =>
      current && library.some((file) => file.id === current.id)
        ? current
        : undefined,
    );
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
      <LauncherButton
        type="button"
        className="text-button"
        ref={trigger}
        aria-label="Documents & images"
        onClick={() => {
          dialog.current?.showModal();
          if (dialog.current) dialog.current.scrollTop = 0;
          setOpen(true);
          void run(load);
        }}
      >
        Documents & images
      </LauncherButton>
      <LauncherDialog
        ref={dialog}
        className="provider-dialog"
        aria-label="Documents and knowledge"
        onClose={() => {
          setOpen(false);
          setImagePreview(undefined);
          request.current?.abort();
          restoreDialogFocus(dialog.current, trigger.current);
        }}
      >
        <header>
          <h2>Documents and knowledge</h2>
          <button
            type="button"
            className="text-button"
            aria-label="Close documents"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </header>
        <p className="dialog-intro">
          Choose files, preview excerpts, then approve what this chat can use.
          Uploading or selecting a file does not send it to the model.
        </p>
        {open && state && (
          <VisionImages
            client={client}
            conversation={state}
            files={files}
            disabled={busy || conversation.run?.status === 'running'}
            onChange={(saved) => {
              setState(saved);
              onChange(saved);
            }}
          />
        )}
        {state?.documentSources ? (
          <section
            aria-label="Active document context"
            className="document-context-summary"
          >
            <div className="action-row">
              <p>
                <strong>
                  {state.documentSources.sources.length} excerpts included in
                  future requests
                </strong>
              </p>
              <button
                type="button"
                disabled={busy || conversation.run?.status === 'running'}
                onClick={() => void run((signal) => save(signal, true))}
              >
                Remove document context
              </button>
            </div>
            <details>
              <summary>Review active excerpts</summary>
              <DocumentSources value={state.documentSources} />
            </details>
          </section>
        ) : (
          state && (
            <p className="field-help">
              No document excerpts are included in future requests.
            </p>
          )
        )}
        <details>
          <summary>Extraction limits and recovery</summary>
          <p>
            Private reusable text, PDF, DOCX, XLSX, PNG, and JPEG files. Up to
            20 files: 128,000 bytes for text and 2,000,000 bytes for other
            formats. English OCR runs locally for images and PDF pages without a
            text layer. OCR can make mistakes; verify important facts against
            the original. OCR approval sends only text excerpts, not image
            pixels. Vision images require separate consent. No OCR, embeddings,
            or document content is sent to an external extraction service.
          </p>
          <p>
            Only approved excerpts go to the model on future sends. They remain
            copied into chat context and the latest run even if you delete the
            original file. Remove active document context to stop future
            inclusion; delete the chat to remove its saved copies.
          </p>
          <p>
            PDFs: up to 50 pages, with at most 10 image-only pages using OCR.
            Images: at most 4 million pixels and 4096 pixels per edge. PDF OCR
            rasterization is bounded to the same size. DOCX main-document
            paragraphs and tables; XLSX stored cell values with sheet/row
            labels. Layout, charts, embedded Office images, and headers are not
            reproduced. Mixed PDF pages use their text layer; image content on
            those pages, handwriting, and languages other than English may be
            missed. Formulas are never executed; cached values can be stale.
            Extracted line numbers refer to the preview, not the original
            layout.
          </p>
          <p>
            Jobs have a 30-second deadline and a 128,000-byte extracted-text
            limit. Files exceeding limits fail rather than silently truncate.
            Closing this panel does not cancel processing. Cancel queued or
            processing files below; retry failed, cancelled, or interrupted jobs
            without uploading again. Uploaded originals remain available to
            download until deleted.
          </p>
        </details>
        <button type="button" disabled={busy} onClick={() => void run(load)}>
          Reload documents
        </button>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!file) return;
            void run(async (signal) => {
              const text = TEXT_EXTENSIONS.includes(
                file.name.split('.').at(-1)?.toLowerCase() ?? '',
              );
              const limit = text ? MAX_TEXT_DOCUMENT_BYTES : MAX_DOCUMENT_BYTES;
              if (file.size > limit)
                throw new Error(
                  `File exceeds ${limit.toLocaleString('en-US')} bytes.`,
                );
              const added = await client.uploadDocument(
                file,
                inProject ? (state?.projectId ?? null) : null,
                signal,
              );
              await load(signal);
              if (signal.aborted) return;
              setFile(null);
              if (picker.current) picker.current.value = '';
              if (added.status === 'ready')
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
                accept={SUPPORTED_DOCUMENT_EXTENSIONS.map(
                  (ext) => '.' + ext,
                ).join(',')}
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
          <p className="field-help">
            {selected.length} of 5 files selected. Only ready files can be used.
          </p>
          {!files.length && <p>No documents uploaded.</p>}
          {files.map((document) => (
            <section
              key={document.id}
              aria-label={document.name}
              className="document-card"
            >
              <label className="document-selection">
                <input
                  type="checkbox"
                  aria-label={`Select ${document.name}`}
                  checked={selected.includes(document.id)}
                  disabled={
                    document.status !== 'ready' ||
                    (!selected.includes(document.id) && selected.length >= 5)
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
                <span>{document.name}</span>
              </label>
              <div className="document-meta">
                <span>
                  {document.bytes.toLocaleString()} bytes ·{' '}
                  {document.projectId
                    ? 'project-associated'
                    : 'account library'}
                </span>
                <span role="status">Processing: {document.status}</span>
                <time dateTime={document.createdAt} title={document.createdAt}>
                  {new Date(document.createdAt).toLocaleDateString()}
                </time>
              </div>
              {document.error && <p role="alert">{document.error}</p>}
              <div className="action-row document-actions">
                {[
                  'queued',
                  'processing',
                  'failed',
                  'cancelled',
                  'interrupted',
                ].includes(document.status) && (
                  <button
                    type="button"
                    aria-label={`${['queued', 'processing'].includes(document.status) ? 'Cancel' : 'Retry'} processing ${document.name}`}
                    onClick={() =>
                      void run(async (signal) => {
                        await client.documentAction(
                          document.id,
                          ['queued', 'processing'].includes(document.status)
                            ? 'cancel'
                            : 'retry',
                          signal,
                        );
                        await load(signal);
                      })
                    }
                  >
                    {['queued', 'processing'].includes(document.status)
                      ? 'Cancel'
                      : 'Retry'}{' '}
                    processing
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Download ${document.name}`}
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
                  Download
                </button>
                {document.status === 'ready' &&
                  /\.(png|jpe?g)$/i.test(document.name) && (
                    <button
                      type="button"
                      aria-label={`Preview image ${document.name}`}
                      onClick={() =>
                        void run(async (signal) => {
                          const blob = await client.downloadDocument(
                            document.id,
                            signal,
                          );
                          if (signal.aborted) return;
                          const type = /\.png$/i.test(document.name)
                            ? 'image/png'
                            : 'image/jpeg';
                          setImagePreview({
                            id: document.id,
                            name: document.name,
                            url: URL.createObjectURL(
                              new Blob([blob], { type }),
                            ),
                          });
                        })
                      }
                    >
                      Preview image
                    </button>
                  )}
                <button
                  type="button"
                  className="danger-button"
                  aria-label={`Delete ${document.name}`}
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
                  Delete
                </button>
              </div>
            </section>
          ))}
          {imagePreview && (
            <figure className="document-image-preview">
              <img
                src={imagePreview.url}
                alt={`Original image: ${imagePreview.name}`}
                style={{
                  maxWidth: '100%',
                  maxHeight: '24rem',
                  objectFit: 'contain',
                }}
              />
              <figcaption>
                Original {imagePreview.name}. OCR text may differ from the
                image.
              </figcaption>
              <button type="button" onClick={() => setImagePreview(undefined)}>
                Close image preview
              </button>
            </figure>
          )}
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
            Choose up to five files. Local full-text indexing matches words and
            prefixes, ignoring case and accents. Up to 32 distinct terms are
            used; chunks matching more terms rank first. Blank selects the
            beginning of files. At most eight 1,800-character excerpts are
            included. No embedding service receives your files.
          </p>
          <button
            type="button"
            className="primary-button"
            disabled={
              !selected.length ||
              selected.some(
                (id) =>
                  files.find((file) => file.id === id)?.status !== 'ready',
              )
            }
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
            <h3>Review before sharing</h3>
            <DocumentSources value={preview} />
            <p className="field-help">
              Approved excerpts are saved with the chat and sent on future
              requests. Deleting a library file does not remove those saved
              copies.
            </p>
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
              className="primary-button"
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
        {busy && <p role="status">Working with documents…</p>}
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
      </LauncherDialog>
    </>
  );
}
