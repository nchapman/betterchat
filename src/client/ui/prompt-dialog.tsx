import { useState, type FormEvent } from 'react';
import { Button } from './button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from './dialog';
import { Field, FormStatus } from './form';

/** Single-value input dialog, replacing native window.prompt. */
export function PromptDialog({
  open,
  onClose,
  ...form
}: {
  open: boolean;
  onClose: () => void;
  onSubmit: (value: string) => void;
  title: string;
  label: string;
  type?: 'text' | 'password';
  confirmLabel?: string;
  busy?: boolean;
  error?: unknown;
  maxLength?: number;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-sm">
        {/* Unmounted on close, so each opening starts with an empty input. */}
        <PromptForm onClose={onClose} {...form} />
      </DialogContent>
    </Dialog>
  );
}

function PromptForm({
  onClose,
  onSubmit,
  title,
  label,
  type = 'text',
  confirmLabel = 'Save',
  busy = false,
  error,
  maxLength,
}: {
  onClose: () => void;
  onSubmit: (value: string) => void;
  title: string;
  label: string;
  type?: 'text' | 'password';
  confirmLabel?: string;
  busy?: boolean;
  error?: unknown;
  maxLength?: number;
}) {
  const [value, setValue] = useState('');
  // Names are trimmed; passwords must reach the server exactly as typed.
  const prepared = type === 'password' ? value : value.trim();

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!busy && prepared) onSubmit(prepared);
  }

  return (
    <>
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription className="sr-only">{label}</DialogDescription>
      <form onSubmit={submit} className="mt-4 grid gap-4">
        <Field
          autoFocus
          type={type}
          label={label}
          maxLength={maxLength}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <FormStatus error={error} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !prepared}>
            {confirmLabel}
          </Button>
        </div>
      </form>
    </>
  );
}
