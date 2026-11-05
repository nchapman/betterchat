import type {
  InputHTMLAttributes,
  ReactNode,
  TextareaHTMLAttributes,
} from 'react';

/** A labelled input. */
export function Field({
  label,
  hint,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  hint?: ReactNode;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input className="input" {...props} />
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

/** A labelled textarea. */
export function TextAreaField({
  label,
  hint,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & {
  label: string;
  hint?: ReactNode;
}) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <textarea className="input" rows={5} {...props} />
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

/** An inline error or success message for a form. */
export function FormStatus({
  error,
  success,
}: {
  error?: unknown;
  success?: string | false;
}) {
  if (error)
    return (
      <p className="form-error" role="alert">
        {error instanceof Error ? error.message : String(error)}
      </p>
    );
  if (success)
    return (
      <p className="form-success" role="status">
        {success}
      </p>
    );
  return null;
}
