import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { api } from '../api/client';
import { Button } from '../ui/button';
import { FormStatus } from '../ui/form';

export function DataSettings() {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const importData = useMutation({
    mutationFn: async (file: File) =>
      api<{ projects: number; chats: number }>('/data/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: await file.text(),
      }),
    onSuccess: () => queryClient.invalidateQueries(),
  });

  return (
    <section className="settings-section">
      <h2>Your data</h2>
      <p className="muted">
        Export your chats and projects as JSON. Importing adds them to this
        account as copies, alongside what is already here.
      </p>
      <div className="row">
        <Button asChild variant="secondary">
          <a href="/api/data/export" download>
            Export
          </a>
        </Button>
        <Button
          variant="secondary"
          disabled={importData.isPending}
          onClick={() => input.current?.click()}
        >
          {importData.isPending ? 'Importing…' : 'Import'}
        </Button>
      </div>
      <input
        ref={input}
        type="file"
        accept="application/json,.json"
        hidden
        aria-label="Import file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) importData.mutate(file);
          event.target.value = '';
        }}
      />
      <FormStatus
        error={importData.error}
        success={
          importData.data &&
          `Imported ${importData.data.chats} chats and ${importData.data.projects} projects.`
        }
      />
    </section>
  );
}
