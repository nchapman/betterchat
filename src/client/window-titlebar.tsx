import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Minus,
  PanelLeft,
  Square,
  X,
} from 'lucide-react';
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { Button } from './ui/button';
import { windowChrome } from './lib/window-chrome';

interface WindowControls {
  minimize: () => void;
  toggleMaximize: () => void;
  isMaximized: () => Promise<boolean>;
  close: () => void;
  startDragging: () => void;
}

/**
 * ChatGPT-style titlebar band. On macOS the native traffic lights float over
 * its left end; on Windows/Linux it carries the min/max/close buttons. The
 * band moves the window when dragged and maximizes on a double-click. It is
 * only rendered when the Tauri shell reports a chrome style, so web builds
 * never see it.
 */
export interface TitlebarNav {
  onBack: () => void;
  onForward: () => void;
  canBack: boolean;
  canForward: boolean;
}

export function WindowTitlebar({
  sidebarOpen,
  onToggleSidebar,
  nav,
  children,
}: {
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
  nav?: TitlebarNav;
  /** Content for the band right of the sidebar zone, e.g. the chat title. */
  children?: ReactNode;
}) {
  const [win, setWin] = useState<WindowControls | null>(null);
  const [maximized, setMaximized] = useState(false);

  // The window API is imported lazily so web bundles never load it.
  useEffect(() => {
    let alive = true;
    void import('@tauri-apps/api/window')
      .then((mod) => {
        if (!alive) return;
        const current = mod.getCurrentWindow();
        setWin({
          minimize: () => void current.minimize(),
          toggleMaximize: () => void current.toggleMaximize(),
          isMaximized: () => current.isMaximized(),
          close: () => void current.close(),
          startDragging: () => void current.startDragging(),
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  // Keep the maximize/restore icon in sync with the window state. Only the
  // window-buttons style renders that icon, and only that style's capability
  // grants is_maximized, so skip the sync on macOS.
  useEffect(() => {
    if (!win || windowChrome !== 'window-buttons') return;
    let alive = true;
    const sync = () =>
      void win.isMaximized().then((value) => {
        if (alive) setMaximized(value);
      });
    sync();
    window.addEventListener('resize', sync);
    return () => {
      alive = false;
      window.removeEventListener('resize', sync);
    };
  }, [win]);

  function onBandMouseDown(event: MouseEvent) {
    if (event.button !== 0) return;
    // Never hijack presses on interactive elements inside the band.
    if ((event.target as Element).closest('button, a, input, [data-no-drag]'))
      return;
    event.preventDefault();
    if (!win) return;
    if (event.detail === 2) win.toggleMaximize();
    else win.startDragging();
  }

  return (
    <header className="window-titlebar" onMouseDown={onBandMouseDown}>
      <div className={`titlebar-zone${sidebarOpen ? ' wide' : ''}`}>
        {windowChrome === 'traffic-lights' && (
          <span className="titlebar-lights" aria-hidden="true" />
        )}
        {onToggleSidebar && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={sidebarOpen ? 'Close sidebar' : 'Open sidebar'}
            title={sidebarOpen ? 'Close sidebar' : 'Open sidebar'}
            aria-controls="workspace-sidebar"
            aria-expanded={!!sidebarOpen}
            onClick={onToggleSidebar}
          >
            <PanelLeft size={16} />
          </Button>
        )}
        {/* Back/forward are right-aligned at the edge of the sidebar zone, like ChatGPT. */}
        {nav && (
          <div className="titlebar-arrows">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Back"
              title="Back"
              disabled={!nav.canBack}
              onClick={nav.onBack}
            >
              <ChevronLeft size={17} />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Forward"
              title="Forward"
              disabled={!nav.canForward}
              onClick={nav.onForward}
            >
              <ChevronRight size={17} />
            </Button>
          </div>
        )}
      </div>
      <div className="titlebar-nav">
        {children}
        {windowChrome === 'window-buttons' && win && (
          <div className="window-buttons">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Minimize"
              title="Minimize"
              onClick={win.minimize}
            >
              <Minus size={16} />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={maximized ? 'Restore' : 'Maximize'}
              title={maximized ? 'Restore' : 'Maximize'}
              onClick={win.toggleMaximize}
            >
              {maximized ? <Copy size={14} /> : <Square size={14} />}
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="close-window hover:bg-[#c42b37] hover:text-white"
              aria-label="Close"
              title="Close"
              onClick={win.close}
            >
              <X size={16} />
            </Button>
          </div>
        )}
      </div>
    </header>
  );
}
