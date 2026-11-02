import { LauncherButton, LauncherDialog } from '../../components/options-menu';
import { DialogSections } from '../../components/dialog-sections';
import { useEffect, useRef, useState } from 'react';
import type { createAccountChatClient } from '../../api/chat';
import type { Conversation } from '../../../shared/chat';
import type { WebContext, SearchProvider } from '../../../shared/web-search';
type Client = ReturnType<typeof createAccountChatClient>;
export function WebSources({ value }: { value: WebContext }) {
  return (
    <section aria-label="Web source evidence" className="project-context">
      <p>
        {value.provider === 'parallel' ? 'Parallel' : 'Brave LLM Context'} ·{' '}
        {value.query} · {value.searchedAt}
      </p>
      <p>
        {value.extraction
          ? 'URL extraction excerpts (Parallel)'
          : 'Search excerpts, not full-page reads.'}{' '}
        {value.limited ? 'Some results were omitted or shortened.' : ''}
      </p>
      {value.extraction && (
        <div>
          <p>Requested URL: {value.extraction.requestedUrl}</p>
          <p>Checked URL chain: {value.extraction.checkedUrls.join(' → ')}</p>
          <p>
            Provider-processed contents are untrusted text. Parallel
            independently resolves and follows redirects and may cache results;
            these checks do not pin its fetch or guarantee fresh contents.
          </p>
        </div>
      )}
      {value.sources.map((source, index) => (
        <details key={source.id}>
          <summary>
            Source {index + 1}: {source.title}
          </summary>
          <a
            href={source.url}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
          >
            {source.url}
          </a>
          <pre>{source.excerpt || 'No excerpt supplied.'}</pre>
          {source.truncated && (
            <p>Excerpt/title shortened to the application limit.</p>
          )}
        </details>
      ))}
    </section>
  );
}
export function WebSearch({
  client,
  conversation,
  onChange,
}: {
  client: Client;
  conversation: Conversation;
  onChange: (state: Conversation) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    request = useRef<AbortController>(null);
  const [capabilities, setCapabilities] =
    useState<Awaited<ReturnType<Client['webCapabilities']>>>();
  const [state, setState] = useState<Conversation>();
  const [section, setSection] = useState<'search' | 'url' | 'sources'>(
    'search',
  );
  const [provider, setProvider] = useState<SearchProvider>('parallel'),
    [query, setQuery] = useState(''),
    [url, setUrl] = useState('');
  const [result, setResult] = useState<WebContext>(),
    [selected, setSelected] = useState<string[]>([]),
    [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState<
      'load' | 'search' | 'extract' | 'save' | null
    >(null),
    [error, setError] = useState('');
  useEffect(() => () => request.current?.abort(), []);
  function start() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError('');
    return controller.signal;
  }
  async function load() {
    const signal = start();
    setBusy('load');
    setState(undefined);
    try {
      const [settings, latest] = await Promise.all([
        client.webCapabilities(signal),
        client.get(conversation.id, signal),
      ]);
      if (signal.aborted) return;
      setCapabilities(settings);
      setState(latest);
      onChange(latest);
      if (!settings.parallel && settings.brave) setProvider('brave');
    } catch {
      if (!signal.aborted)
        setError(
          'Could not load search settings. Reload sources to try again.',
        );
    } finally {
      if (request.current?.signal === signal) setBusy(null);
    }
  }
  async function search(extract = false) {
    const label = extract ? 'URL reading' : 'Search';
    const signal = start();
    setBusy(extract ? 'extract' : 'search');
    setResult(undefined);
    setSelected([]);
    setApproved(false);
    try {
      const found = extract
        ? await client.webExtract(url, signal)
        : await client.webSearch(provider, query, signal);
      if (signal.aborted) return;
      setResult(found);
      setSelected(found.sources.map((source) => source.id));
    } catch (cause) {
      if (request.current?.signal !== signal) return;
      setError(
        signal.aborted
          ? `${label} cancelled. The provider may have completed the request; no sources were attached.`
          : cause instanceof Error
            ? `${label} failed. ${cause.message}`
            : `${label} failed. No sources were attached.`,
      );
    } finally {
      if (request.current?.signal === signal) setBusy(null);
    }
  }
  async function save(clear = false) {
    if (!state || (!clear && !result)) return;
    const signal = start();
    setBusy('save');
    try {
      // Streaming can advance the revision while the user reviews search results.
      // Refresh it, but never silently overwrite another client's source selection.
      const latest = await client.get(state.id, signal);
      if (
        JSON.stringify(latest.webSources ?? null) !==
        JSON.stringify(state.webSources ?? null)
      )
        throw new Error(
          'Web source selection changed. Reload sources before replacing it.',
        );
      const saved = await client.updateWebSources(
        state.id,
        latest.revision,
        clear ? null : { searchId: result!.id, sourceIds: selected },
        signal,
      );
      if (signal.aborted) return;
      setState(saved);
      onChange(saved);
      setApproved(false);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? `${cause.message} Reload sources to confirm the saved state before retrying.`
          : 'Could not confirm the source update. Reload sources.',
      );
    } finally {
      if (request.current?.signal === signal) setBusy(null);
    }
  }
  return (
    <>
      <LauncherButton
        aria-label="Search the web"
        type="button"
        className="text-button"
        onClick={() => {
          dialog.current?.showModal();
          void load();
        }}
      >
        Search the web
      </LauncherButton>
      <LauncherDialog
        ref={dialog}
        className="provider-dialog"
        aria-label="Web search and sources"
        onClose={() => request.current?.abort()}
      >
        <header>
          <h2>Search the web</h2>
          <button
            aria-label="Close web search"
            type="button"
            className="text-button"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </header>
        <div className="settings-toolbar" aria-label="Current web sources">
          <p className="settings-meta">
            {state
              ? `In this chat: ${state.webSources?.sources.length ?? 0} web sources for future requests`
              : busy === 'load'
                ? 'Loading current web sources…'
                : 'Current web sources unavailable. Reload sources to check.'}
          </p>
          {state?.webSources && (
            <button
              type="button"
              disabled={!!busy || conversation.run?.status === 'running'}
              onClick={() => void save(true)}
            >
              Remove web context
            </button>
          )}
        </div>
        {state?.webSources && (
          <p className="field-help">
            Removing stops future inclusion; the last run keeps its recorded
            sources.
          </p>
        )}
        {busy && (
          <p role="status">
            {busy === 'extract'
              ? 'Reading URL with Parallel…'
              : busy === 'search'
                ? 'Searching the selected service…'
                : busy === 'save'
                  ? 'Saving source selection…'
                  : 'Loading sources…'}
          </p>
        )}
        {(busy === 'search' || busy === 'extract') && (
          <button type="button" onClick={() => request.current?.abort()}>
            {busy === 'extract' ? 'Cancel URL reading' : 'Cancel search'}
          </button>
        )}
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
        <DialogSections
          label="Web search sections"
          value={section}
          onChange={setSection}
          sections={[
            {
              id: 'search',
              label: 'Search web',
              content: (
                <section className="settings-section">
                  {!capabilities && (
                    <p role="status">
                      {busy === 'load'
                        ? 'Checking search availability…'
                        : 'Search availability unknown. Open Sources and reload sources to check configuration.'}
                    </p>
                  )}
                  {capabilities &&
                    !capabilities.parallel &&
                    !capabilities.brave && (
                      <p className="settings-notice" role="status">
                        Search the web unavailable. The operator must configure
                        API credentials and confirm result-storage rights.
                      </p>
                    )}
                  {capabilities &&
                    !capabilities[provider] &&
                    (capabilities.parallel || capabilities.brave) && (
                      <p className="settings-notice" role="status">
                        Selected search provider unavailable. Choose a
                        configured provider; no automatic request or fallback is
                        made.
                      </p>
                    )}
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void search();
                    }}
                  >
                    <fieldset disabled={!!busy || !capabilities}>
                      <legend>Search the web</legend>
                      <label>
                        Search provider
                        <select
                          value={provider}
                          onChange={(event) =>
                            setProvider(event.target.value as SearchProvider)
                          }
                        >
                          <option
                            value="parallel"
                            disabled={!capabilities?.parallel}
                          >
                            Parallel
                          </option>
                          <option value="brave" disabled={!capabilities?.brave}>
                            Brave LLM Context
                          </option>
                        </select>
                      </label>
                      <label>
                        Web query
                        <input
                          value={query}
                          onChange={(event) => setQuery(event.target.value)}
                          maxLength={200}
                          required
                        />
                      </label>
                      <p className="settings-notice">
                        Only your query goes to the selected service when you
                        click Search web. No automatic search or provider
                        fallback. Queries/results may be retained by that
                        service. Parallel is recommended; Brave search does not
                        read arbitrary URLs.
                      </p>
                      <p className="field-help">
                        Search previews expire after five minutes or server
                        restart. Review and explicitly attach excerpts below;
                        searching alone does not include them in chat.
                      </p>
                      <button
                        type="submit"
                        disabled={!query.trim() || !capabilities?.[provider]}
                      >
                        Search web
                      </button>
                    </fieldset>
                  </form>
                </section>
              ),
            },
            {
              id: 'url',
              label: 'Read URL',
              content: (
                <section className="settings-section">
                  {!capabilities && (
                    <p role="status">
                      {busy === 'load'
                        ? 'Checking URL reading availability…'
                        : 'URL reading availability unknown. Open Sources and reload sources to check configuration.'}
                    </p>
                  )}
                  {capabilities && !capabilities.urlReading && (
                    <p className="settings-notice" role="status">
                      URL reading unavailable. Separate Parallel extraction
                      requires operator credentials, storage approval, and
                      egress confirmation.
                    </p>
                  )}
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void search(true);
                    }}
                  >
                    <fieldset disabled={!!busy || !capabilities?.urlReading}>
                      <legend>Read a URL</legend>
                      <p>
                        Clicking Read URL checks the target from this server and
                        shares the URL with Parallel, without browser cookies or
                        account credentials. Only public HTTP(S) URLs on
                        standard ports are supported, not JavaScript or
                        authenticated pages. Do not submit signed or private
                        URLs.
                      </p>
                      <details className="settings-disclosure">
                        <summary>Redirects and cached results</summary>
                        <p>
                          Parallel independently resolves and follows redirects
                          and may cache results. Our checks do not pin the
                          vendor fetch or guarantee fresh contents.
                        </p>
                      </details>
                      <label>
                        Public URL
                        <input
                          type="url"
                          value={url}
                          onChange={(event) => setUrl(event.target.value)}
                          maxLength={2000}
                          required
                        />
                      </label>
                      <p className="field-help">
                        URLs/results may be retained by Parallel. Previews
                        expire after five minutes or server restart.
                      </p>
                      <button type="submit" disabled={!url.trim()}>
                        Read URL
                      </button>
                    </fieldset>
                  </form>
                </section>
              ),
            },
            {
              id: 'sources',
              label: state
                ? `Sources (${state.webSources?.sources.length ?? 0})`
                : 'Sources',
              content: (
                <section className="settings-section">
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={() => void load()}
                  >
                    Reload sources
                  </button>
                  {state?.webSources ? (
                    <section aria-label="Active web context">
                      <h3>Included in future requests</h3>
                      <WebSources value={state.webSources} />
                    </section>
                  ) : (
                    state && (
                      <p>No web sources are included in future requests.</p>
                    )
                  )}
                </section>
              ),
            },
          ]}
        />
        {result && (
          <section
            aria-label={
              result.extraction ? 'URL reading preview' : 'Search preview'
            }
            className="settings-section"
          >
            <h3>
              {result.extraction ? 'Read URL' : 'Search web'}: review before
              sharing
            </h3>
            <WebSources value={result} />
            {!result.sources.length && (
              <p>No usable results. No sources were attached.</p>
            )}
            <fieldset
              disabled={!!busy || conversation.run?.status === 'running'}
            >
              <legend>Choose excerpts</legend>
              {result.sources.map((source, index) => (
                <label key={source.id}>
                  <input
                    type="checkbox"
                    checked={selected.includes(source.id)}
                    onChange={(event) =>
                      setSelected((ids) =>
                        event.target.checked
                          ? [...ids, source.id]
                          : ids.filter((id) => id !== source.id),
                      )
                    }
                  />
                  Include source {index + 1}
                </label>
              ))}
              <p className="settings-notice">
                Attaching results stores them with this chat and shares them
                with its model on future sends until removed. Queries, URLs, and
                results may be retained by the external service. Previews expire
                after five minutes or server restart.
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={approved}
                  onChange={(event) => setApproved(event.target.checked)}
                />
                Store selected excerpts and send them to this chat’s model
              </label>
              <button
                className="primary-button"
                type="button"
                disabled={!approved || !selected.length || !state}
                onClick={() => void save()}
              >
                Use selected sources
              </button>
            </fieldset>
          </section>
        )}
      </LauncherDialog>
    </>
  );
}
