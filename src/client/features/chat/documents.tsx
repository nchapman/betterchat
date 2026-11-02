import { LauncherButton, LauncherDialog } from '../../components/options-menu';
import { DialogSections } from '../../components/dialog-sections';
import { createPortal } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import { restoreDialogFocus } from '../../platform/dialog';
import { ChatApiError, type createAccountChatClient } from '../../api/chat';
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
  const previewSection = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [imageSummaryTarget, setImageSummaryTarget] =
    useState<HTMLDivElement | null>(null);
  const [section, setSection] = useState<'documents' | 'images' | 'upload'>(
    'documents',
  );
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
    // Only move to a newly requested preview while its task is still visible.
    if (
      preview &&
      dialog.current?.open &&
      previewSection.current?.getClientRects().length
    ) {
      previewSection.current.focus();
    }
  }, [preview]);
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
          <h2>Documents &amp; images</h2>
          <button
            type="button"
            className="text-button"
            aria-label="Close documents"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </header>
        <div className="settings-toolbar">
          <p className="settings-meta">
            {state
              ? `In this chat: ${state.documentSources?.sources.length ?? 0} excerpts · ${state.imageSources?.length ?? 0} images`
              : busy
                ? 'Loading current chat attachments…'
                : 'Current chat attachments unavailable. Reload documents to check.'}
          </p>
          <button type="button" disabled={busy} onClick={() => void run(load)}>
            Reload documents
          </button>
        </div>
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
            <p className="field-help">
              Removing stops future inclusion; it does not erase excerpts
              recorded for the latest run.
            </p>
            <details className="settings-disclosure">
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
        <div ref={setImageSummaryTarget} />
        <DialogSections
          label="Documents and images sections"
          value={section}
          onChange={setSection}
          sections={[
            {
              id: 'documents',
              label: 'Documents',
              content: (
                <section className="settings-section">
                  <p className="dialog-intro">
                    Choose files, preview text excerpts, then approve what this
                    chat can use. Uploading or selecting a file does not send it
                    to the model.
                  </p>
                  <button type="button" onClick={() => setSection('upload')}>
                    Upload a file
                  </button>
                  <fieldset disabled={busy || !state}>
                    <legend>Private document library</legend>
                    <p className="field-help">
                      {selected.length} of 5 files selected for preview, not yet
                      included.
                    </p>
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
                    <p className="field-help">
                      Choose up to five ready files below. Leave the query blank
                      for the beginning of files. Previewing uses local
                      processing; no embedding service receives your files.
                      Selection alone does not include excerpts.
                    </p>
                    <details className="settings-disclosure">
                      <summary>Excerpt matching and limits</summary>
                      <p>
                        Local full-text indexing matches words and prefixes,
                        ignoring case and accents. Up to 32 distinct terms are
                        used; chunks matching more terms rank first. At most
                        eight 1,800-character excerpts are included.
                      </p>
                    </details>
                    <div className="settings-entity-list">
                      {!files.length && (
                        <p>
                          No documents uploaded. Upload a file to get started.
                        </p>
                      )}
                      {files.map((document) => (
                        <section
                          key={document.id}
                          aria-label={document.name}
                          className="settings-entity-row"
                        >
                          <label className="document-selection">
                            <input
                              type="checkbox"
                              aria-label={`Select ${document.name}`}
                              checked={selected.includes(document.id)}
                              disabled={
                                document.status !== 'ready' ||
                                (!selected.includes(document.id) &&
                                  selected.length >= 5)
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
                          <p className="settings-meta">
                            Processing: {document.status}
                          </p>
                          {document.error && (
                            <p role="alert">{document.error}</p>
                          )}
                        </section>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="primary-button"
                      disabled={
                        !selected.length ||
                        selected.some(
                          (id) =>
                            files.find((file) => file.id === id)?.status !==
                            'ready',
                        )
                      }
                      onClick={() =>
                        void run(async (signal) => {
                          const input = { documentIds: selected, query };
                          const found = await client.retrieveDocuments(
                            input,
                            signal,
                          );
                          if (signal.aborted) return;
                          setPreview(found);
                          setPreviewInput(input);
                          setApproved(false);
                        })
                      }
                    >
                      Preview excerpts
                    </button>
                    {preview && (
                      <section
                        aria-label="Document preview"
                        ref={previewSection}
                        tabIndex={-1}
                      >
                        <h3>Review before sharing</h3>
                        <DocumentSources value={preview} />
                        <p className="field-help">
                          Approved excerpts are saved with the chat and sent on
                          future requests. Deleting a library file does not
                          remove those saved copies.
                        </p>
                        <label>
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={approved}
                            onChange={(event) =>
                              setApproved(event.target.checked)
                            }
                          />
                          Store these excerpts and send them to this chat’s
                          model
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
                  </fieldset>
                </section>
              ),
            },
            {
              id: 'images',
              label: 'Images',
              content: (
                <section className="settings-section">
                  {open && state && (
                    <VisionImages
                      summaryTarget={imageSummaryTarget}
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
                  <button type="button" onClick={() => setSection('upload')}>
                    Upload an image
                  </button>
                </section>
              ),
            },
            {
              id: 'upload',
              label: 'Upload',
              content: (
                <section className="settings-section">
                  <p className="settings-notice">
                    Upload and manage private files. Uploading does not approve
                    text excerpts or image pixels for sharing.
                  </p>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (!file) return;
                      void run(async (signal) => {
                        const text = TEXT_EXTENSIONS.includes(
                          file.name.split('.').at(-1)?.toLowerCase() ?? '',
                        );
                        const limit = text
                          ? MAX_TEXT_DOCUMENT_BYTES
                          : MAX_DOCUMENT_BYTES;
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
                            ids.includes(added.id)
                              ? ids
                              : [...ids.slice(0, 4), added.id],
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
                          onChange={(event) =>
                            setFile(event.target.files?.[0] ?? null)
                          }
                        />
                      </label>
                      {state?.projectId && (
                        <label>
                          <input
                            type="checkbox"
                            checked={inProject}
                            onChange={(event) =>
                              setInProject(event.target.checked)
                            }
                          />
                          Associate upload with this chat’s project
                        </label>
                      )}
                      <button type="submit" disabled={!file}>
                        Upload document
                      </button>
                    </fieldset>
                  </form>
                  <details className="settings-disclosure">
                    <summary>Extraction limits and recovery</summary>
                    <p>
                      Private reusable text, PDF, DOCX, XLSX, PNG, and JPEG
                      files. Up to 20 files: 128,000 bytes for text and
                      2,000,000 bytes for other formats. English OCR runs
                      locally for images and PDF pages without a text layer. OCR
                      can make mistakes; verify important facts against the
                      original. OCR approval sends only text excerpts, not image
                      pixels. Vision images require separate consent. No OCR,
                      embeddings, or document content is sent to an external
                      extraction service.
                    </p>
                    <p>
                      Only approved excerpts go to the model on future sends.
                      They remain copied into chat context and the latest run
                      even if you delete the original file. Remove active
                      document context to stop future inclusion; delete the chat
                      to remove its saved copies.
                    </p>
                    <p>
                      PDFs: up to 50 pages, with at most 10 image-only pages
                      using OCR. Images: at most 4 million pixels and 4096
                      pixels per edge. PDF OCR rasterization is bounded to the
                      same size. DOCX main-document paragraphs and tables; XLSX
                      stored cell values with sheet/row labels. Layout, charts,
                      embedded Office images, and headers are not reproduced.
                      Mixed PDF pages use their text layer; image content on
                      those pages, handwriting, and languages other than English
                      may be missed. Formulas are never executed; cached values
                      can be stale. Extracted line numbers refer to the preview,
                      not the original layout.
                    </p>
                    <p>
                      Jobs have a 30-second deadline and a 128,000-byte
                      extracted-text limit. Files exceeding limits fail rather
                      than silently truncate. Closing this panel does not cancel
                      processing. Cancel queued or processing files below; retry
                      failed, cancelled, or interrupted jobs without uploading
                      again. Uploaded originals remain available to download
                      until deleted.
                    </p>
                  </details>
                  <fieldset disabled={busy || !state}>
                    <legend>Manage library files</legend>
                    {!files.length && <p>No documents uploaded.</p>}
                    {files.map((document) => (
                      <section
                        key={document.id}
                        aria-label={document.name}
                        className="document-card"
                      >
                        <h4>{document.name}</h4>
                        <div className="document-meta">
                          <span>
                            {document.bytes.toLocaleString()} bytes ·{' '}
                            {document.projectId
                              ? 'project-associated'
                              : 'account library'}
                          </span>
                          <span role="status">
                            Processing: {document.status}
                          </span>
                          <time
                            dateTime={document.createdAt}
                            title={document.createdAt}
                          >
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
                                    ['queued', 'processing'].includes(
                                      document.status,
                                    )
                                      ? 'cancel'
                                      : 'retry',
                                    signal,
                                  );
                                  await load(signal);
                                })
                              }
                            >
                              {['queued', 'processing'].includes(
                                document.status,
                              )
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
                                setTimeout(
                                  () => URL.revokeObjectURL(url),
                                  1000,
                                );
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
                                  await client.deleteDocument(
                                    document.id,
                                    signal,
                                  );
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
                          Original {imagePreview.name}. OCR text may differ from
                          the image.
                        </figcaption>
                        <button
                          type="button"
                          onClick={() => setImagePreview(undefined)}
                        >
                          Close image preview
                        </button>
                      </figure>
                    )}
                  </fieldset>
                  <button type="button" onClick={() => setSection('documents')}>
                    Choose document excerpts
                  </button>
                </section>
              ),
            },
          ]}
        />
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

// Keep image consent and its request lifetime independent of task navigation.
// The active selection is portaled above the tabs so removal and request feedback
// remain accessible even while the Images panel is hidden.
function VisionImages({
  summaryTarget,
  client,
  conversation,
  files,
  onChange,
  disabled,
}: {
  summaryTarget: HTMLDivElement | null;
  client: ReturnType<typeof createAccountChatClient>;
  conversation: Conversation;
  files: DocumentInfo[];
  onChange: (state: Conversation) => void;
  disabled: boolean;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  // Library management lives in another mounted tab. Drop vanished originals
  // before exposing a save action, and renew consent for the changed selection.
  const availableSelection = selected.filter((id) =>
    files.some((file) => file.id === id),
  );
  if (availableSelection.length !== selected.length) {
    setSelected(availableSelection);
    setConsent(false);
  }
  useEffect(() => () => request.current?.abort(), []);
  async function save(clear: boolean) {
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const saved = await client.setImages(
        conversation.id,
        {
          revision: conversation.revision,
          documentIds: clear ? [] : selected,
          consent: clear ? false : consent,
        },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        onChange(saved);
        setConsent(false);
        if (clear) setSelected([]);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ChatApiError && cause.status === 409) {
        try {
          const latest = await client.get(conversation.id, controller.signal);
          if (!controller.signal.aborted) onChange(latest);
        } catch {
          /* Keep local selection for explicit retry. */
        }
      }
      setError(
        (cause instanceof Error ? cause.message : 'Image selection failed.') +
          ' Review the current selection before retrying.',
      );
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const clearImages = (
    <button
      type="button"
      disabled={busy || disabled || !conversation.imageSources?.length}
      onClick={() => void save(true)}
    >
      Clear selected images
    </button>
  );
  const summary =
    conversation.imageSources?.length || busy || error ? (
      <div className="settings-section">
        {!!conversation.imageSources?.length && (
          <>
            <details className="settings-disclosure">
              <summary>
                Review images included in future sends, edits, and retries
              </summary>
              <div aria-label="Active vision images">
                {(conversation.imageSources ?? []).map((source) => (
                  <p key={source.documentId}>
                    {source.name}
                    {!files.some((file) => file.id === source.documentId)
                      ? ' — unavailable; clear selected images to remove'
                      : ''}
                  </p>
                ))}
              </div>
            </details>
            {clearImages}
          </>
        )}
        {busy && <p role="status">Saving image selection…</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    ) : null;
  return (
    <section aria-label="Vision images">
      <h3>Vision images</h3>
      <p>
        OCR excerpts are text, not image bytes. Only this separate consent sends
        image pixels to the model provider. PNG/JPG/JPEG only, up to 2 MB each
        and 4 images; OCR status is not required.
      </p>
      {!conversation.imageSources?.length && <p>No active vision images.</p>}
      {files
        .filter((file) => /\.(png|jpe?g)$/i.test(file.name))
        .map((file) => (
          <label key={file.id}>
            <input
              type="checkbox"
              checked={selected.includes(file.id)}
              disabled={busy || disabled}
              onChange={(event) => {
                setConsent(false);
                if (event.target.checked && selected.length >= 4) {
                  setError(
                    'Select at most 4 vision images. Remove an image before adding another.',
                  );
                  return;
                }
                setError('');
                setSelected((ids) =>
                  event.target.checked
                    ? [...ids, file.id]
                    : ids.filter((id) => id !== file.id),
                );
              }}
            />
            Image pixels: {file.name}
          </label>
        ))}
      <p>
        Saved images persist for future sends, edits, and retries until removed.
        Historical answer evidence does not select images automatically.
      </p>
      <details className="settings-disclosure">
        <summary>Image conversion and token limits</summary>
        <p>
          Original metadata is stripped. Images are flattened and resized to a
          1024-pixel edge JPEG; only the first frame is used and conversion is
          lossy. The 2048 tokens per image is a budget reserve, not actual model
          tokenization.
        </p>
      </details>
      <label>
        <input
          type="checkbox"
          checked={consent}
          disabled={busy || disabled}
          onChange={(event) => setConsent(event.target.checked)}
        />
        Send selected image pixels to the model provider
      </label>
      <div className="action-row">
        <button
          type="button"
          disabled={busy || disabled || !consent || !selected.length}
          onClick={() => void save(false)}
        >
          Use images
        </button>
        {!conversation.imageSources?.length && clearImages}
      </div>
      {summaryTarget ? createPortal(summary, summaryTarget) : summary}
    </section>
  );
}
