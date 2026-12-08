import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { fetchChat, keys, useChats } from '../api/queries';
import { ChatMenu } from './chat-menu';
import { ChatTitleInput } from './chat-title-input';

export function ConversationHeader({
  chatId,
  inTitlebar,
}: {
  chatId: string;
  /** The desktop titlebar band is itself the header landmark, so the title
   * renders as a plain container there instead of nesting a header. */
  inTitlebar?: boolean;
}) {
  const [renaming, setRenaming] = useState(false);
  const summary = useChats().data?.find((chat) => chat.id === chatId);
  // Archived conversations aren't in the default sidebar list. Share the
  // saved-chat query with the thread instead of assuming a visible row.
  const detail = useQuery({
    queryKey: keys.chat(chatId),
    queryFn: ({ signal }) => fetchChat(chatId, signal),
    enabled: !summary,
  });
  const archived = useChats(true, !summary && detail.data?.archived === true);
  const chat =
    summary ?? archived.data?.find((chat) => chat.id === chatId) ?? detail.data;
  if (!chat) return null;
  const Root = inTitlebar ? 'div' : 'header';
  return (
    <Root className="conversation-header">
      {renaming ? (
        <ChatTitleInput chat={chat} onDone={() => setRenaming(false)} />
      ) : (
        <>
          <h1 className="truncate">{chat.title || 'New chat'}</h1>
          <ChatMenu
            chat={chat}
            label="Conversation actions"
            onRename={() => setRenaming(true)}
          />
        </>
      )}
    </Root>
  );
}
