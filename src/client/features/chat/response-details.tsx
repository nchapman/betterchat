import type { Conversation } from '../../../shared/chat';
import type { Project } from '../../../shared/projects';
import { ImageAccounting } from './vision-images';
import { WebSources } from './web-search';
import { DocumentSources } from './documents';
import { McpEvidence } from './mcp';

export function ResponseDetails({
  conversation,
  project,
}: {
  conversation: Conversation;
  project: Project | undefined;
}) {
  return (
    <>
      {conversation.projectId && (
        <details className="project-context">
          <summary>
            Project: {project?.name ?? 'Unavailable — reload projects'}
          </summary>
          <p>
            Project defaults (conversation overrides may replace these; inspect
            Context and instructions for resolved settings):
          </p>
          <pre>{project?.instructions || 'No project instructions.'}</pre>
          <p>
            Project model default:{' '}
            {project?.model || 'Selected connection default'}. An explicit model
            selection takes priority.
          </p>
        </details>
      )}
      {conversation.run && (
        <details className="thread-details">
          <summary>Response details</summary>
          <div>
            {conversation.run && (
              <details className="project-context">
                <summary>Instructions used for last response</summary>
                <pre>
                  {conversation.run.instructions || 'No custom instructions.'}
                </pre>
              </details>
            )}
            {conversation.run?.context?.mcpContext && (
              <details className="project-context">
                <summary>MCP result used for last response</summary>
                <McpEvidence value={conversation.run.context.mcpContext} />
              </details>
            )}
            {conversation.run?.context?.documentSources && (
              <details className="project-context">
                <summary>Documents used for last response</summary>
                <DocumentSources
                  value={conversation.run.context.documentSources}
                />
              </details>
            )}
            {conversation.run?.context?.webSources && (
              <details className="project-context">
                <summary>Web sources used for last response</summary>
                <WebSources value={conversation.run.context.webSources} />
              </details>
            )}
            {conversation.run?.context && (
              <details className="project-context">
                <summary>Run context and usage</summary>
                <p>
                  Estimated input:{' '}
                  {conversation.run.context.estimatedInputTokens} tokens (UTF-8
                  text heuristic plus image reserve, not measured).
                </p>
                <ImageAccounting
                  sources={conversation.run.context.imageSources}
                  reserve={conversation.run.context.estimatedImageTokens}
                />
                <p>
                  Instruction source:{' '}
                  {conversation.run.context.instructionSource}; included
                  messages: {conversation.run.context.messageIds.length};
                  compacted:{' '}
                  {conversation.run.context.compaction ? 'yes' : 'no'}.
                </p>
                <pre>
                  Settings: {JSON.stringify(conversation.run.parameters)}
                </pre>
                <pre>
                  Provider-reported usage:{' '}
                  {conversation.run.usage
                    ? JSON.stringify(conversation.run.usage)
                    : 'not available'}
                </pre>
              </details>
            )}
          </div>
        </details>
      )}
    </>
  );
}
