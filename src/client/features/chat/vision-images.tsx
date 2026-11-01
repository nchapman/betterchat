import { useEffect, useRef, useState } from 'react';
import { ChatApiError, type createAccountChatClient } from '../../api/chat';
import type { Conversation } from '../../../shared/chat';
import type { DocumentInfo } from '../../../shared/documents';
import type { ImageSource } from '../../../shared/images';

export function ImageAccounting({
  sources,
  reserve,
}: {
  sources?: ImageSource[] | undefined;
  reserve?: number | undefined;
}) {
  return (
    <>
      <p>
        Selected images: {sources?.length ?? 0}. Image token reserve
        (model-dependent): {reserve ?? (sources?.length ?? 0) * 2048} tokens.
      </p>
      {sources?.map((source) => (
        <p key={source.documentId}>
          {source.name}
          {source.normalized
            ? ` · ${source.normalized.width} × ${source.normalized.height}`
            : ''}
        </p>
      ))}
    </>
  );
}

export function VisionImages({
  client,
  conversation,
  files,
  onChange,
  disabled,
}: {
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
  return (
    <section aria-label="Vision images">
      <h3>Vision images</h3>
      <p>
        OCR excerpts are text, not image bytes. Only this separate consent sends
        image pixels to the model provider. PNG/JPG/JPEG only, up to 2 MB each
        and 4 images; OCR status is not required.
      </p>
      <p>
        Original metadata is stripped. Images are flattened and resized to a
        1024-pixel edge JPEG; only the first frame is used and conversion is
        lossy. The 2048 tokens per image is a budget reserve, not actual model
        tokenization.
      </p>
      <p>
        Saved images persist for future sends, edits, and retries until removed.
        Historical answer evidence does not select images automatically.
      </p>
      <div aria-label="Active vision images">
        {(conversation.imageSources ?? []).map((source) => (
          <p key={source.documentId}>
            {source.name}
            {!files.some((file) => file.id === source.documentId)
              ? ' — unavailable; clear selected images to remove'
              : ''}
          </p>
        ))}
        {!conversation.imageSources?.length && <p>No active vision images.</p>}
      </div>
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
        <button
          type="button"
          disabled={busy || disabled || !conversation.imageSources?.length}
          onClick={() => void save(true)}
        >
          Clear selected images
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
