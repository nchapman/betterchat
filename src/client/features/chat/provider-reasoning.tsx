import { CopyText } from './rich-text';
import './provider-reasoning.css';

/** Only explicitly exposed provider data reaches this view; never inferred from answer text. */
export function ProviderReasoning({
  text,
  label = 'Provider reasoning',
}: {
  text: string;
  label?: string;
}) {
  if (!text) return null;
  return (
    <details className="provider-reasoning">
      <summary>{label}</summary>
      <p className="field-help">
        Supplied explicitly by the model provider, not a verified explanation.
        Saved with this chat and included in exports; not sent in future model
        context. Copy message copies only the answer.
      </p>
      <pre tabIndex={0} aria-label="Provider reasoning text">
        {text}
      </pre>
      <CopyText text={text} label="Copy reasoning" />
    </details>
  );
}
