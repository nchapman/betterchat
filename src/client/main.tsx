import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { queryClient, startQueryPersistence } from './api/cache';
import { fetchChat, keys } from './api/queries';
import { App } from './app';
import { setChatFinishHandler } from './chat/chat-store';
import { applyTheme, readTheme } from './lib/storage';
import './styles/base.css';
import './styles/layout.css';
import './styles/chat.css';
import './styles/markdown.css';
import './styles/settings.css';

applyTheme(readTheme());

startQueryPersistence();

// Refresh saved history after the server has committed a reply. Cancel any
// older history request so it cannot overwrite the completed conversation.
setChatFinishHandler((id) => {
  void queryClient.invalidateQueries({ queryKey: ['chats'] });
  void queryClient
    .cancelQueries({ queryKey: keys.chat(id) })
    .then(() =>
      queryClient.fetchQuery({
        queryKey: keys.chat(id),
        queryFn: ({ signal }) => fetchChat(id, signal),
        staleTime: 0,
      }),
    )
    .catch(() => {});
});

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element.');
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
