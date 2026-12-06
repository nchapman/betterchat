import type { TextMessagePartProps } from '@assistant-ui/react';
import { Component, memo, type ReactNode } from 'react';
import { MarkdownText as RichMarkdown } from './rich-markdown';

function PlainText({ text }: { text: string }) {
  return (
    <div className="markdown" style={{ whiteSpace: 'pre-wrap' }}>
      {text}
    </div>
  );
}

/** A formatting failure must not take the whole conversation down. */
class RenderingBoundary extends Component<
  { text: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <>
        <PlainText text={this.props.text} />
        <div className="message-note" role="status">
          Formatting unavailable. Reload to retry.
        </div>
      </>
    );
  }
}

/** Message markdown, bundled with the page so replies render on first paint. */
export const MarkdownText = memo(function MarkdownText({
  text,
}: TextMessagePartProps) {
  return (
    <RenderingBoundary text={text}>
      <RichMarkdown />
    </RenderingBoundary>
  );
});
