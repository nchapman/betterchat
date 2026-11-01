import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MessageEvidence } from '../../../shared/evidence';
import { restoreDialogFocus } from '../../platform/dialog';
import { answerSources } from './answer-source-entries';
import { AnswerSourcesContext } from './answer-sources-context';
import './answer-sources.css';

export function AnswerSources({
  evidence,
  children,
}: {
  evidence?: MessageEvidence | undefined;
  children: ReactNode;
}) {
  const sources = useMemo(() => answerSources(evidence), [evidence]);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [selected, setSelected] = useState('');
  function open(target: string, button: HTMLButtonElement) {
    trigger.current = button;
    // WebKit does not focus pointer-clicked buttons; establish the native return target.
    button.focus({ preventScroll: true });
    setSelected(target);
    dialog.current?.showModal();
    if (dialog.current) dialog.current.scrollTop = 0;
  }
  if (!sources.length) return children;
  return (
    <AnswerSourcesContext.Provider value={{ sources, open }}>
      {children}
      <button
        type="button"
        className="text-button"
        onClick={(event) => open('', event.currentTarget)}
      >
        Sources ({sources.length})
      </button>
      <dialog
        ref={dialog}
        className="answer-sources-dialog"
        aria-labelledby={titleId}
        onClose={() => restoreDialogFocus(dialog.current, trigger.current)}
      >
        <h2 id={titleId}>Answer sources</h2>
        <button type="button" onClick={() => dialog.current?.close()}>
          Close answer sources
        </button>
        <p>
          Frozen evidence sent for this answer, not verified claims or a fresh
          retrieval. Opening this panel does not fetch URLs, run tools, or add
          evidence to future requests.
        </p>
        <label>
          Source to inspect
          <select
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
          >
            <option value="">All sources</option>
            {sources.map((source) => (
              <option key={source.target} value={source.target}>
                {source.title}
              </option>
            ))}
          </select>
        </label>
        {sources
          .filter((source) => !selected || source.target === selected)
          .map((source) => (
            <section key={source.target} aria-label={source.title}>
              <h3>{source.title}</h3>
              <p>
                {source.kind} · Citation target: <code>{source.target}</code>
              </p>
              <ul>
                {source.provenance.map((detail, index) => (
                  <li key={index}>{detail}</li>
                ))}
              </ul>
              {source.url && (
                <a
                  href={source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  referrerPolicy="no-referrer"
                >
                  Open original page: {source.url}
                </a>
              )}
              <pre>{source.excerpt}</pre>
            </section>
          ))}
      </dialog>
    </AnswerSourcesContext.Provider>
  );
}
