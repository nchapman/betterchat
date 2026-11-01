import { ServerConnection } from './features/connection/server-connection';

export function App() {
  return (
    <div className="app-shell">
      <header className="app-header">
        <a className="wordmark" href="./" aria-label="BetterChat home">
          <span className="brand-mark" aria-hidden="true">
            b
          </span>
          BetterChat
        </a>
        <span className="development-label">Foundation preview</span>
      </header>
      <main>
        <div className="intro">
          <p className="eyebrow">A little less noise.</p>
          <h1>
            Room for better
            <br />
            conversations.
          </h1>
          <p className="intro-description">
            Your models. Your workspace. A simpler place to think, explore, and
            get things done.
          </p>
        </div>
        <ServerConnection />
        <p className="preview-note">
          Development preview. The browser chat is still the explicitly enabled
          streaming spike.
          <br />
          Account sessions and the durable chat API are available; chat history
          and UI integration are in progress.
        </p>
      </main>
      <footer>Self-hosted. Built to stay simple.</footer>
    </div>
  );
}
