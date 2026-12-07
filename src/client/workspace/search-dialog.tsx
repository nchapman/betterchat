import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useChats, useChatSearch } from '../api/queries';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '../ui/dialog';
import { Input } from '../ui/form';

/** Full-text search over the user's chats. */
export function SearchDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const search = useChatSearch(query);
  const recent = useChats().data ?? [];
  const results = query.trim()
    ? (search.data ?? [])
    : recent.slice(0, 8).map((chat) => ({ ...chat, snippet: '' }));

  function open(id: string) {
    onClose();
    void navigate(`/c/${id}`);
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogTitle>Search chats</DialogTitle>
        <DialogDescription className="sr-only">
          Full-text search over your chats.
        </DialogDescription>
        <Input
          className="mt-4"
          autoFocus
          placeholder="Search chats"
          aria-label="Search chats"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && results[0]) open(results[0].id);
          }}
        />
        <ul className="search-list">
          {results.map((chat) => (
            <li key={chat.id}>
              <button type="button" onClick={() => open(chat.id)}>
                <span className="search-title">{chat.title || 'Untitled'}</span>
                {chat.snippet && (
                  <span className="search-snippet">{chat.snippet}</span>
                )}
              </button>
            </li>
          ))}
          {query.trim() && search.data?.length === 0 && (
            <li className="muted empty">No matches.</li>
          )}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
