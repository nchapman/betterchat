import type { Conversation } from '../../../shared/chat';
import {
  conversationTitle,
  type HistorySummary,
} from '../../../shared/history';

export function summarize(
  conversation: Conversation,
  updatedAt = 0,
): HistorySummary {
  return {
    id: conversation.id,
    revision: conversation.revision,
    title: conversationTitle(conversation),
    pinned: Boolean(conversation.pinned),
    archived: Boolean(conversation.archived),
    projectId: conversation.projectId ?? null,
    runStatus: conversation.run?.status ?? null,
    updatedAt,
  };
}

// Keep server ordering/page membership, but show newly streamed titles and status.
export function overlayHistory(
  page: HistorySummary[],
  snapshots: Conversation[],
): HistorySummary[] {
  return page.map((summary) => {
    const snapshot = snapshots.find((item) => item.id === summary.id);
    return snapshot && snapshot.revision >= summary.revision
      ? summarize(snapshot, summary.updatedAt)
      : summary;
  });
}
