import {
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { cn } from '../lib/utils';

interface LabelledProps {
  label: string;
  hint?: ReactNode;
  /** Keep the label for assistive tech without showing it, for controls that
   * carry their own visible text or a placeholder. */
  hideLabel?: boolean;
}

/** A bare input. Use Field for one with a label. */
export function Input({
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cn('input', className)} />;
}

/** A bare textarea. Use TextAreaField for one with a label. */
export function TextArea({
  className,
  rows = 5,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} rows={rows} className={cn('input', className)} />;
}

/** A bare select. Use SelectField for one with a label. */
export function Select({
  className,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...props} className={cn('input', className)}>
      {children}
    </select>
  );
}

/**
 * Wires a label and optional hint to a control by id. A wrapping <label>
 * would fold the hint into the control's accessible name, so the hint is
 * announced separately through aria-describedby instead.
 */
function useFieldIds() {
  const id = useId();
  return { id, hintId: `${id}-hint` };
}

/** A labelled input. */
export function Field({
  label,
  hint,
  hideLabel = false,
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement> & LabelledProps) {
  const { id, hintId } = useFieldIds();
  return (
    <div className="field">
      <label htmlFor={id} className={cn('field-label', hideLabel && 'sr-only')}>
        {label}
      </label>
      {/* Spread first so the wiring below always wins. */}
      <Input
        {...props}
        id={id}
        className={className}
        aria-describedby={hint ? hintId : undefined}
      />
      {hint && (
        <span id={hintId} className="field-hint">
          {hint}
        </span>
      )}
    </div>
  );
}

/** A labelled textarea. */
export function TextAreaField({
  label,
  hint,
  hideLabel = false,
  className,
  rows = 5,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & LabelledProps) {
  const { id, hintId } = useFieldIds();
  return (
    <div className="field">
      <label htmlFor={id} className={cn('field-label', hideLabel && 'sr-only')}>
        {label}
      </label>
      <TextArea
        {...props}
        id={id}
        rows={rows}
        className={className}
        aria-describedby={hint ? hintId : undefined}
      />
      {hint && (
        <span id={hintId} className="field-hint">
          {hint}
        </span>
      )}
    </div>
  );
}

/** A labelled select. */
export function SelectField({
  label,
  hint,
  hideLabel = false,
  className,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & LabelledProps) {
  const { id, hintId } = useFieldIds();
  return (
    <div className="field">
      <label htmlFor={id} className={cn('field-label', hideLabel && 'sr-only')}>
        {label}
      </label>
      <Select
        {...props}
        id={id}
        className={className}
        aria-describedby={hint ? hintId : undefined}
      >
        {children}
      </Select>
      {hint && (
        <span id={hintId} className="field-hint">
          {hint}
        </span>
      )}
    </div>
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
