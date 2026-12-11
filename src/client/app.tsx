import { useEffect, useState, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router';
import { windowChrome } from './lib/window-chrome';
import { queryClient } from './api/cache';
import { errorMessage } from './api/client';
import { hasServer, isDesktop } from './api/connection';
import { useSession } from './api/queries';
import { checkForUpdate } from './api/updater';
import { ServerPicker } from './auth/server-picker';
import { SignIn } from './auth/sign-in';
import { ChatPage, NewChatPage, NewProjectChatPage } from './chat/chat-page';
import {
  ProjectOverview,
  ProjectRoute,
  ProjectSettings,
} from './projects/project-page';
import { Workspace } from './workspace/workspace';
import { WindowTitlebar } from './window-titlebar';

const router = createBrowserRouter([
  {
    element: <Workspace />,
    children: [
      { index: true, element: <NewChatPage /> },
      { path: 'c/:chatId', element: <ChatPage /> },
      {
        path: 'p/:projectId',
        element: <ProjectRoute />,
        children: [
          { index: true, element: <ProjectOverview /> },
          { path: 'new', element: <NewProjectChatPage /> },
          { path: 'settings', element: <ProjectSettings /> },
        ],
      },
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
  let screen: ReactNode;
  if (!serverReady)
    screen = <ServerPicker onConnected={() => setServerReady(true)} />;
  else if (session.isPending) screen = null;
  else if (session.error && !session.data)
    screen = <div className="page-message">{errorMessage(session.error)}</div>;
  else if (!session.data?.user)
    screen = <SignIn setup={session.data?.setupRequired ?? false} />;
  // The workspace draws its own titlebar (it owns the sidebar toggle).
  else return <RouterProvider router={router} />;

  // Outside the workspace, the desktop shell still needs the titlebar band so
  // the window can be dragged and closed on every screen.
  if (!windowChrome) return screen;
  return (
    <div className="app-shell desktop-chrome">
      <WindowTitlebar />
      {screen}
    </div>
  );
}
