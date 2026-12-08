import { useEffect, useState } from 'react';
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router';
import { queryClient } from './api/cache';
import { errorMessage } from './api/client';
import { hasServer, isDesktop } from './api/connection';
import { useSession } from './api/queries';
import { checkForUpdate } from './api/updater';
import { ServerPicker } from './auth/server-picker';
import { SignIn } from './auth/sign-in';
import { ChatPage, NewChatPage } from './chat/chat-page';
import { ProjectPage } from './projects/project-page';
import { Workspace } from './workspace/workspace';

const router = createBrowserRouter([
  {
    element: <Workspace />,
    children: [
      { index: true, element: <NewChatPage /> },
      { path: 'c/:chatId', element: <ChatPage /> },
      { path: 'p/:projectId', element: <NewChatPage /> },
      { path: 'p/:projectId/settings', element: <ProjectPage /> },
      {
        path: 'settings/:section?',
        lazy: async () => {
          const { SettingsPage } = await import('./settings/settings-page');
          return { Component: SettingsPage };
        },
      },
      { path: '*', element: <Navigate to="/" replace /> },
    ],
  },
]);

/** Shows setup or sign-in until there is a session, then the workspace. The
 * desktop app first asks which server to connect to. */
export function App() {
  const [serverReady, setServerReady] = useState(
    () => !isDesktop() || hasServer(),
  );
  const session = useSession(serverReady);

  // Check for desktop updates once on launch so the About panel has a result
  // ready. Failures are ignored; the panel surfaces them when opened.
  useEffect(() => {
    if (!isDesktop()) return;
    void queryClient
      .fetchQuery({
        queryKey: ['desktop-update'],
        queryFn: checkForUpdate,
        retry: false,
      })
      .catch(() => {});
  }, []);
  if (!serverReady)
    return <ServerPicker onConnected={() => setServerReady(true)} />;
  if (session.isPending) return null;
  if (session.error && !session.data)
    return <div className="page-message">{errorMessage(session.error)}</div>;
  if (!session.data?.user)
    return <SignIn setup={session.data?.setupRequired ?? false} />;
  return <RouterProvider router={router} />;
}
