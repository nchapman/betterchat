import { useState, type FormEvent } from 'react';
import { Button } from './button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from './dialog';
import { Input } from './form';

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
}: {
  onClose: () => void;
  onSubmit: (value: string) => void;
  title: string;
  label: string;
  type?: 'text' | 'password';
  confirmLabel?: string;
  busy?: boolean;
}) {
  const [value, setValue] = useState('');
  // Names are trimmed; passwords must reach the server exactly as typed.
  const prepared = type === 'password' ? value : value.trim();

  function submit(event: FormEvent) {
    event.preventDefault();
    if (prepared) onSubmit(prepared);
  }

  return (
    <>
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription className="sr-only">{label}</DialogDescription>
      <form onSubmit={submit} className="mt-4 grid gap-4">
        <Input
          autoFocus
          type={type}
          aria-label={label}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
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
