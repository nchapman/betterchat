import { AppearanceSettings } from './features/appearance/appearance-settings';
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
        <AppearanceSettings />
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
          Development preview. Signed-in accounts use durable chat and history;
          the operator-token streaming spike remains a separate development
          path.
          <br />
          Provider settings, projects, files, search, and MCP are still in
          progress.
        </p>
      </main>
      <footer>Self-hosted. Built to stay simple.</footer>
    </div>
  );
}
