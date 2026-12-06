import hljs from 'highlight.js/lib/common';
import type { SyntaxHighlighterProps } from '@assistant-ui/react-markdown';

/** Highlighted code fence, downloaded only when a chat shows code. */
export default function CodeHighlight({
  components: { Pre, Code },
  language,
  code,
}: SyntaxHighlighterProps) {
  // Unknown languages stay plain, as with the old ignoreMissing setup.
  const highlighted = hljs.getLanguage(language)
    ? hljs.highlight(code, { language, ignoreIllegals: true }).value
    : undefined;
  return (
    <Pre>
      {highlighted === undefined ? (
        <Code className={`language-${language}`}>{code}</Code>
      ) : (
        <Code
          className={`hljs language-${language}`}
          dangerouslySetInnerHTML={{ __html: highlighted }}
        />
      )}
    </Pre>
  );
}
