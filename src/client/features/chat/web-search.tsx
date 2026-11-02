import { LauncherButton, LauncherDialog } from '../../components/options-menu';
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
          <h2>Web search and sources</h2>
          <button
            aria-label="Close web search"
            type="button"
            className="text-button"
            onClick={() => dialog.current?.close()}
          >
            Close
          </button>
        </header>
        <p>
          Search runs only when you click Search web. Only your query goes to
          the selected service; no automatic search or provider fallback.
          Parallel is recommended. Brave search does not read arbitrary URLs.
        </p>
        <p>
          Attaching results stores them with this chat and shares them with its
          model on future sends until removed. Queries/results may be retained
          by the search service. Search previews expire after five minutes or
          server restart.
        </p>
        <button type="button" disabled={!!busy} onClick={() => void load()}>
          Reload sources
        </button>
        {capabilities && !capabilities.parallel && !capabilities.brave && (
          <p>
            Search the web unavailable. The operator must configure API
            credentials and confirm result-storage rights.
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
                <option value="parallel" disabled={!capabilities?.parallel}>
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
            <button
              type="submit"
              disabled={!query.trim() || !capabilities?.[provider]}
            >
              Search web
            </button>
          </fieldset>
        </form>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void search(true);
          }}
        >
          <fieldset disabled={!!busy || !capabilities?.urlReading}>
            <legend>Read a URL</legend>
            <p>
              Clicking Read URL checks the target from this server and shares
              the URL with Parallel, without browser cookies or account
              credentials. Only public HTTP(S) URLs on standard ports are
              supported, not JavaScript or authenticated pages. Do not submit
              signed or private URLs.
            </p>
            <p>
              Parallel independently resolves and follows redirects and may
              cache results. Our checks do not pin the vendor fetch or guarantee
              fresh contents.
            </p>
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
            <button type="submit" disabled={!url.trim()}>
              Read URL
            </button>
          </fieldset>
        </form>
        {capabilities && !capabilities.urlReading && (
          <p>
            URL reading unavailable. Separate Parallel extraction requires
            operator credentials, storage approval, and egress confirmation.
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
        {result && (
          <section
            aria-label={
              result.extraction ? 'URL reading preview' : 'Search preview'
            }
          >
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
        {state?.webSources ? (
          <section aria-label="Active web context">
            <h3>Included in future requests</h3>
            <WebSources value={state.webSources} />
            <button
              type="button"
              disabled={!!busy || conversation.run?.status === 'running'}
              onClick={() => void save(true)}
            >
              Remove web context
            </button>
            <p>
              Removing stops future inclusion; the last run keeps its recorded
              sources.
            </p>
          </section>
        ) : (
          state && <p>No web sources are included in future requests.</p>
        )}
        {error && (
          <p role="alert" className="error-message">
            {error}
          </p>
        )}
      </LauncherDialog>
    </>
  );
}
