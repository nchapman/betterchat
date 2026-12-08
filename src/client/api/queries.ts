import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
} from '@tanstack/react-query';
import type {
  Chat,
  ChatSearchResult,
  ChatSummary,
  FileInfo,
  McpServer,
  McpTool,
  Member,
  ModelList,
  Project,
  Provider,
  SessionInfo,
  User,
  WebSearchSettings,
} from '../../shared/api';
import { api, notifyUnauthorized } from './client';

export const keys = {
  session: ['session'],
  chats: (archived = false) => ['chats', { archived }],
  chat: (id: string) => ['chat', id],
  search: (query: string) => ['chats', 'search', query],
  models: ['models'],
  providers: ['providers'],
  projects: ['projects'],
  projectFiles: (id: string) => ['projects', id, 'files'],
  members: ['members'],
  webSearch: ['web-search'],
  mcpServers: ['mcp-servers'],
  mcpTools: (id: string) => ['mcp-servers', id, 'tools'],
} satisfies Record<string, QueryKey | ((...args: never[]) => QueryKey)>;

export const useSession = (enabled = true) =>
  useQuery({
    queryKey: keys.session,
    enabled,
    queryFn: async () => {
      const session = await api<SessionInfo>('/session');
      if (!session.user) notifyUnauthorized();
      return session;
    },
    staleTime: 0,
  });

/** The signed-in user; only call below the signed-in gate. */
export function useUser(): User {
  const { data } = useSession();
  if (!data?.user) throw new Error('useUser requires a signed-in user.');
  return data.user;
}

export const useChats = (archived = false, enabled = true) =>
  useQuery({
    queryKey: keys.chats(archived),
    queryFn: () => api<ChatSummary[]>(`/chats${archived ? '?archived=1' : ''}`),
    enabled,
    // Refresh summaries, not entire conversations, and only while a title is running.
    refetchInterval: ({ state }) =>
      state.data?.some((chat) => chat.titlePending) ? 2_000 : false,
  });

export const useChatSearch = (query: string) =>
  useQuery({
    queryKey: keys.search(query),
    queryFn: () =>
      api<ChatSearchResult[]>(`/chats/search?q=${encodeURIComponent(query)}`),
    enabled: query.trim().length > 0,
    placeholderData: (previous) => previous,
  });

export const fetchChat = (id: string, signal?: AbortSignal) =>
  api<Chat>(`/chats/${id}`, { signal });

export const useModels = () =>
  useQuery({
    queryKey: keys.models,
    queryFn: () => api<ModelList>('/models'),
    staleTime: 60_000,
  });

export const useProviders = () =>
  useQuery({
    queryKey: keys.providers,
    queryFn: () => api<Provider[]>('/providers'),
  });

export const useProjects = () =>
  useQuery({
    queryKey: keys.projects,
    queryFn: () => api<Project[]>('/projects'),
  });

export const useProjectFiles = (projectId: string) =>
  useQuery({
    queryKey: keys.projectFiles(projectId),
    queryFn: () => api<FileInfo[]>(`/projects/${projectId}/files`),
  });

export const useMembers = () =>
  useQuery({
    queryKey: keys.members,
    queryFn: () => api<Member[]>('/members'),
  });

export const useWebSearchSettings = () =>
  useQuery({
    queryKey: keys.webSearch,
    queryFn: () => api<WebSearchSettings>('/settings/web-search'),
  });

export const useMcpServers = () =>
  useQuery({
    queryKey: keys.mcpServers,
    queryFn: () => api<McpServer[]>('/mcp/servers'),
  });

export const useMcpTools = (serverId: string) =>
  useQuery({
    queryKey: keys.mcpTools(serverId),
    queryFn: () => api<McpTool[]>(`/mcp/servers/${serverId}/tools`),
    retry: false,
  });

/**
 * A mutation that refreshes the given queries when it succeeds. Most writes
 * in the app are "call the API, then refetch what changed".
 */
export function useApiMutation<TInput = void, TResult = unknown>(
  mutationFn: (input: TInput) => Promise<TResult>,
  invalidate: QueryKey[] = [],
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: async () => {
      await Promise.all(
        invalidate.map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
    },
  });
}

/** Updates a chat's title, pin, archive, or project. */
export function useUpdateChat() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      ...changes
    }: { id: string } & Partial<
      Pick<Chat, 'title' | 'pinned' | 'archived' | 'projectId'>
    >) => api<ChatSummary>(`/chats/${id}`, { method: 'PATCH', json: changes }),
    onSuccess: (updated) => {
      for (const [key, chats] of client.getQueriesData<ChatSummary[]>({
        queryKey: ['chats'],
      })) {
        const filter = key[1];
        if (
          !chats ||
          typeof filter !== 'object' ||
          !filter ||
          !('archived' in filter)
        )
          continue;
        client.setQueryData(
          key,
          chats
            .map((chat) => (chat.id === updated.id ? updated : chat))
            .filter((chat) => chat.archived === filter.archived),
        );
      }
      client.setQueryData<Chat>(keys.chat(updated.id), (old) =>
        old ? { ...old, ...updated } : old,
      );
      void client.invalidateQueries({ queryKey: ['chats'] });
    },
  });
}

export function useDeleteChat() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api(`/chats/${id}`, { method: 'DELETE' }),
    onSuccess: (_, id) => {
      client.removeQueries({ queryKey: keys.chat(id) });
      client.setQueriesData<ChatSummary[]>({ queryKey: ['chats'] }, (chats) =>
        chats?.filter((chat) => chat.id !== id),
      );
      void client.invalidateQueries({ queryKey: ['chats'] });
    },
  });
}
