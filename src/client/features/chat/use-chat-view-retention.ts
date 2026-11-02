import { useLayoutEffect, useRef, useState } from 'react';
import type { ChatStore } from './chat-store';
import {
  chatViewProtection,
  type ChatViewState,
  type ReadChatView,
} from './chat-view-cache';

export type RegisterChatView = (id: string, read: ReadChatView) => () => void;

/** Only lightweight local view state crosses a retirement/remount boundary. */
export function useChatViewRetention({
  store,
  initialView,
  registerView,
  modelOverride,
  providerOverride,
  toolsNeedAttention,
  hasSearchTarget,
  active,
}: {
  store: ChatStore;
  initialView: ChatViewState | undefined;
  registerView: RegisterChatView | undefined;
  modelOverride: string | null;
  providerOverride: string | null;
  toolsNeedAttention: boolean;
  hasSearchTarget: boolean;
  active: boolean;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [savedScroll] = useState(initialView?.scrollTop);
  // Disable growth-following while restoring a reader's position. Disabling
  // initialization alone does not stop assistant-ui's resize-driven following.
  const [followOutput, setFollowOutput] = useState(savedScroll === undefined);
  const extraProtection = useRef(toolsNeedAttention);
  const view = useRef<ChatViewState>({
    modelOverride,
    providerOverride,
    ...(savedScroll !== undefined ? { scrollTop: savedScroll } : {}),
  });
  useLayoutEffect(() => {
    view.current.modelOverride = modelOverride;
    view.current.providerOverride = providerOverride;
    extraProtection.current = toolsNeedAttention;
  }, [modelOverride, providerOverride, toolsNeedAttention]);
  useLayoutEffect(
    () =>
      registerView?.(store.getSnapshot().conversation.id, () => {
        const reason = chatViewProtection(
          store.getSnapshot(),
          extraProtection.current,
        );
        return {
          protected: reason !== undefined,
          ...(reason ? { reason } : {}),
          view: { ...view.current },
        };
      }),
    [registerView, store],
  );
  useLayoutEffect(() => {
    const offset = view.current.scrollTop;
    if (active && !hasSearchTarget && offset !== undefined && viewport.current)
      viewport.current.scrollTop = offset;
  }, [active, hasSearchTarget]);

  return {
    ref: viewport,
    autoScroll: active && followOutput,
    scrollToBottomOnInitialize: savedScroll === undefined,
    onScroll: () => {
      const element = viewport.current;
      // display:none views can report zero during layout; that is not a new
      // reading position. Keep the last visible offset instead.
      if (!active || !element || element.clientHeight === 0) return;
      view.current.scrollTop = element.scrollTop;
      setFollowOutput(
        element.scrollHeight - element.clientHeight - element.scrollTop <= 2,
      );
    },
  };
}
