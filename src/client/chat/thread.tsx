import {
  ActionBarPrimitive,
  AttachmentPrimitive,
  AuiIf,
  ComposerPrimitive,
  ErrorPrimitive,
  MessagePrimitive,
  ThreadPrimitive,
  useAui,
  useAuiState,
  type Attachment,
} from '@assistant-ui/react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  FileText,
  Paperclip,
  Pencil,
  Plus,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import type { MessageMetadata } from '../../shared/api';
import { useModels } from '../api/queries';
import { FileLink } from '../lib/files';
import { readDraft, writeDraft } from '../lib/storage';
import { useFileSrc } from '../lib/use-file-src';
import { Button } from '../ui/button';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ui/menu';
import { MarkdownText } from './markdown';
import { FilePart, Reasoning, ReasoningGroup, ToolCall } from './message-parts';

/** The message list and composer for the chat in the surrounding runtime. */
export function Thread({
  draftKey,
  restoredText,
  composerTools,
  empty,
}: {
  draftKey: string;
  /** Text to put back in the composer (a message the server rejected). */
  restoredText?: { text: string };
  composerTools: ReactNode;
  empty: ReactNode;
}) {
  return (
    <ThreadPrimitive.Root className="thread">
      <ThreadPrimitive.Viewport className="thread-viewport">
        {empty != null && (
          <ThreadPrimitive.Empty>
            <div className="thread-empty">{empty}</div>
          </ThreadPrimitive.Empty>
        )}
        <div className="messages">
          <ThreadPrimitive.Messages
            components={{ UserMessage, AssistantMessage, EditComposer }}
          />
        </div>
        <div className="thread-scroll-actions">
          <Button
            asChild
            variant="ghost"
            size="icon"
            className="scroll-to-bottom disabled:hidden"
          >
            <ThreadPrimitive.ScrollToBottom aria-label="Scroll to bottom">
              <ArrowDown size={16} />
            </ThreadPrimitive.ScrollToBottom>
          </Button>
        </div>
      </ThreadPrimitive.Viewport>
      <div className="thread-footer">
        <Composer
          draftKey={draftKey}
          restoredText={restoredText}
          tools={composerTools}
        />
      </div>
    </ThreadPrimitive.Root>
  );
}

function Composer({
  draftKey,
  restoredText,
  tools,
}: {
  draftKey: string;
  restoredText?: { text: string };
  tools: ReactNode;
}) {
  return (
    // `compact` opts into the root's single-line detection: while the text
    // fits on one line (and nothing is attached) it renders `data-compact`,
    // which the styles use to lay the composer out in one row. Once the
    // text wraps it expands, and stays so until the input is cleared.
    <ComposerPrimitive.Root className="composer" compact>
      <ComposerPrimitive.AttachmentDropzone className="composer-dropzone">
        <div className="composer-attachments">
          <ComposerPrimitive.Attachments
            components={{ Attachment: ComposerAttachment }}
          />
        </div>
        <div className="composer-attach">
          <AttachmentMenu />
        </div>
        <ComposerPrimitive.Input
          className="composer-input"
          placeholder="Ask BetterChat"
          aria-label="Message"
          rows={1}
          autoFocus
        />
        <div className="composer-controls">
          {tools}
          <AuiIf condition={(s) => !s.thread.isRunning}>
            <Button asChild size="icon">
              <ComposerPrimitive.Send aria-label="Send">
                <ArrowUp size={18} />
              </ComposerPrimitive.Send>
            </Button>
          </AuiIf>
          <AuiIf condition={(s) => s.thread.isRunning}>
            <Button asChild size="icon">
              <ComposerPrimitive.Cancel aria-label="Stop">
                <Square size={14} fill="currentColor" />
              </ComposerPrimitive.Cancel>
            </Button>
          </AuiIf>
        </div>
      </ComposerPrimitive.AttachmentDropzone>
      <DraftSync draftKey={draftKey} restoredText={restoredText} />
    </ComposerPrimitive.Root>
  );
}

function AttachmentMenu() {
  const addAttachment = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Menu>
        <MenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label="Attach files">
            <Plus size={20} />
          </Button>
        </MenuTrigger>
        <MenuContent
          align="start"
          sideOffset={6}
          className="w-max max-w-[calc(100vw-2rem)]"
        >
          <MenuItem onSelect={() => addAttachment.current?.click()}>
            <Paperclip size={16} />
            Add photos &amp; files
            <span className="muted small">Upload from computer</span>
          </MenuItem>
        </MenuContent>
      </Menu>
      {/* The native picker can outlive the menu. Keep its composer scope alive
          until the user chooses files or cancels. */}
      <ComposerPrimitive.AddAttachment ref={addAttachment} hidden multiple />
    </>
  );
}

/** Restores the unsent text for this chat and saves it as the user types. */
function DraftSync({
  draftKey,
  restoredText,
}: {
  draftKey: string;
  restoredText?: { text: string };
}) {
  const aui = useAui();
  const text = useAuiState((s) => s.composer.text);
  useEffect(() => {
    const draft = readDraft(draftKey);
    if (draft) aui.composer().setText(draft);
  }, [aui, draftKey]);
  useEffect(() => {
    if (restoredText) aui.composer().setText(restoredText.text);
  }, [aui, restoredText]);
  useEffect(() => writeDraft(draftKey, text), [draftKey, text]);
  return null;
}

function ComposerAttachment() {
  const status = useAuiState((s) => s.attachment.status);
  return (
    <AttachmentPrimitive.Root
      className={`attachment-chip${status.type === 'running' ? ' uploading' : ''}${status.type === 'incomplete' ? ' failed' : ''}`}
    >
      <FileText size={14} />
      <AttachmentPrimitive.Name />
      {status.type === 'running' && <span className="muted">uploading…</span>}
      {status.type === 'incomplete' && (
        <span className="attachment-error" role="alert">
          {status.message ?? 'Upload failed.'}
        </span>
      )}
      <Button asChild variant="ghost" size="icon-sm">
        <AttachmentPrimitive.Remove aria-label="Remove attachment">
          <X size={13} />
        </AttachmentPrimitive.Remove>
      </Button>
    </AttachmentPrimitive.Root>
  );
}

function MessageAttachment({ attachment }: { attachment: Attachment }) {
  const part = attachment.content?.[0];
  const path =
    part?.type === 'image'
      ? part.image
      : part?.type === 'file'
        ? part.data
        : undefined;
  // Desktop resolves API files through the bearer token; see lib/files.tsx.
  const src = useFileSrc(path);
  if (!path) return null;
  if (part?.type === 'image')
    return (
      <FileLink
        className="attachment-image"
        path={path}
        filename={attachment.name}
      >
        <img src={src} alt={attachment.name} />
      </FileLink>
    );
  return (
    <FileLink
      className="attachment-chip"
      path={path}
      filename={attachment.name}
    >
      <FileText size={14} /> {attachment.name}
    </FileLink>
  );
}

function UserMessage() {
  return (
    <MessagePrimitive.Root className="message user">
      <div className="user-attachments">
        <MessagePrimitive.Attachments>
          {({ attachment }) => <MessageAttachment attachment={attachment} />}
        </MessagePrimitive.Attachments>
      </div>
      <div className="user-bubble">
        <MessagePrimitive.Parts />
      </div>
      <ActionBarPrimitive.Root
        className="action-bar"
        hideWhenRunning
        autohide="not-last"
      >
        <Button asChild variant="ghost" size="icon-sm">
          <ActionBarPrimitive.Edit aria-label="Edit">
            <Pencil size={14} />
          </ActionBarPrimitive.Edit>
        </Button>
        <CopyAction />
      </ActionBarPrimitive.Root>
    </MessagePrimitive.Root>
  );
}

function EditComposer() {
  return (
    <ComposerPrimitive.Root className="message user edit-composer">
      <ComposerPrimitive.Input
        className="composer-input"
        aria-label="Edit message"
        autoFocus
      />
      <div className="edit-actions">
        <Button asChild variant="secondary">
          <ComposerPrimitive.Cancel>Cancel</ComposerPrimitive.Cancel>
        </Button>
        <Button asChild>
          <ComposerPrimitive.Send>Send</ComposerPrimitive.Send>
        </Button>
      </div>
    </ComposerPrimitive.Root>
  );
}

function AssistantMessage() {
  return (
    <MessagePrimitive.Root className="message assistant">
      <MessagePrimitive.Parts
        components={{
          Text: MarkdownText,
          Reasoning,
          ReasoningGroup,
          File: FilePart,
          tools: { Fallback: ToolCall },
        }}
      />
      <MessagePrimitive.Error>
        <ErrorPrimitive.Root className="message-error">
          <ErrorPrimitive.Message />
        </ErrorPrimitive.Root>
      </MessagePrimitive.Error>
      <MessageFooter />
    </MessagePrimitive.Root>
  );
}

/** Saved error, trimmed-history note, and actions under a reply. */
function MessageFooter() {
  const metadata = useAuiState((s) => s.message.metadata.custom) as
    MessageMetadata | undefined;
  return (
    <>
      {metadata?.error && <div className="message-error">{metadata.error}</div>}
      {!!metadata?.omittedMessages && (
        <div className="message-note">
          {metadata.omittedMessages} earlier messages didn’t fit in the model’s
          context and were left out.
        </div>
      )}
      <ActionBarPrimitive.Root
        className="action-bar"
        hideWhenRunning
        autohide="not-last"
      >
        <CopyAction />
        <Button asChild variant="ghost" size="icon-sm">
          <ActionBarPrimitive.Reload aria-label="Regenerate">
            <RotateCcw size={14} />
          </ActionBarPrimitive.Reload>
        </Button>
        {metadata?.modelId && <ModelName metadata={metadata} />}
      </ActionBarPrimitive.Root>
    </>
  );
}

/** The display name of the model that wrote a reply, or its id if unknown. */
function ModelName({ metadata }: { metadata: MessageMetadata }) {
  const models = useModels().data?.models;
  const model = models?.find(
    (m) => m.providerId === metadata.providerId && m.id === metadata.modelId,
  );
  return (
    <span className="message-model" title={metadata.modelId}>
      {model?.name ?? metadata.modelId}
    </span>
  );
}

function CopyAction() {
  const copied = useAuiState((s) => s.message.isCopied);
  return (
    <Button asChild variant="ghost" size="icon-sm">
      <ActionBarPrimitive.Copy aria-label={copied ? 'Copied' : 'Copy'}>
        {copied ? <Check size={14} /> : <Copy size={14} />}
      </ActionBarPrimitive.Copy>
    </Button>
  );
}
