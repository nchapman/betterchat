import { createBrowserRouter, Navigate, RouterProvider } from 'react-router';
import { errorMessage } from './api/client';
import { useSession } from './api/queries';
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

/** Shows setup or sign-in until there is a session, then the workspace. */
export function App() {
  const session = useSession();
  if (session.isPending) return null;
  if (session.error && !session.data)
    return <div className="page-message">{errorMessage(session.error)}</div>;
  if (!session.data?.user)
    return <SignIn setup={session.data?.setupRequired ?? false} />;
  return <RouterProvider router={router} />;
}
