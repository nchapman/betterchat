import type { TextMessagePartProps } from '@assistant-ui/react';
import { Component, lazy, memo, Suspense, type ReactNode } from 'react';

const RichMarkdown = lazy(() =>
  import('./rich-markdown').then(({ MarkdownText }) => ({
    default: MarkdownText,
  })),
);

function PlainText({ text }: { text: string }) {
  return (
    <div className="markdown" style={{ whiteSpace: 'pre-wrap' }}>
      {text}
    </div>
  );
}

/** Failed asset downloads must not take the whole conversation down. */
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

/** Keep parsers, math, and highlighting off the empty-chat load path. */
export const MarkdownText = memo(function MarkdownText({
  text,
}: TextMessagePartProps) {
  return (
    <RenderingBoundary text={text}>
      <Suspense fallback={<PlainText text={text} />}>
        <RichMarkdown />
      </Suspense>
    </RenderingBoundary>
  );
});
