import { useRef } from 'react';
import type { ChatSummary } from '../../shared/api';
import { useUpdateChat } from '../api/queries';
import { Input } from '../ui/form';

export function ChatTitleInput({
  chat,
  onDone,
}: {
  chat: ChatSummary;
  onDone: () => void;
}) {
  const update = useUpdateChat();
  const finished = useRef(false);
  return (
    <form
      className="rename-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (finished.current) return;
        finished.current = true;
        const title = new FormData(event.currentTarget).get('title');
        update.mutate({ id: chat.id, title: String(title ?? '') });
        onDone();
      }}
    >
      <Input
        name="title"
        aria-label="Chat title"
        defaultValue={chat.title}
        autoFocus
        onBlur={(event) => event.currentTarget.form?.requestSubmit()}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          finished.current = true;
          onDone();
        }}
      />
    </form>
  );
}
