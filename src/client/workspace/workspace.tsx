import { PanelLeft } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Outlet, useLocation, useMatch } from 'react-router';
import { Button } from '../ui/button';
import { windowChrome } from '../lib/window-chrome';
import { ConversationHeader } from './conversation-header';
import { SearchDialog } from './search-dialog';
import { Sidebar } from './sidebar';
import { WindowTitlebar } from '../window-titlebar';

const mobileQuery = '(max-width: 800px)';
function subscribeMobile(notify: () => void) {
  const media = window.matchMedia(mobileQuery);
  media.addEventListener('change', notify);
  return () => media.removeEventListener('change', notify);
}

/** Sidebar plus the current page; Cmd/Ctrl+K opens search. */
export function Workspace() {
  const { key } = useLocation();
  const chatId = useMatch('/c/:chatId')?.params.chatId;
  const mobile = useSyncExternalStore(
    subscribeMobile,
    () => window.matchMedia(mobileQuery).matches,
  );
  const [sidebarOpenOn, setSidebarOpenOn] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const sidebarOpen = mobile ? sidebarOpenOn === key : !collapsed;
  const [searchOpen, setSearchOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const closer = useRef<HTMLButtonElement>(null);

  function toggleSidebar(open: boolean) {
    if (mobile) setSidebarOpenOn(open ? key : null);
    else setCollapsed(!open);
    requestAnimationFrame(() => (open ? closer : opener).current?.focus());
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const workspace = (
    <div
      className={`workspace ${sidebarOpen ? 'sidebar-open' : 'sidebar-closed'}`}
      onKeyDown={(event) => {
        if (
          mobile &&
          sidebarOpen &&
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          event.target instanceof Element &&
          event.target.closest('#workspace-sidebar')
        )
          toggleSidebar(false);
      }}
    >
      <Sidebar
        hidden={!sidebarOpen}
        closeRef={closer}
        onClose={() => toggleSidebar(false)}
        onSearch={() => setSearchOpen(true)}
      />
      <div className="sidebar-scrim" onClick={() => toggleSidebar(false)} />
      <main className="workspace-main" inert={mobile && sidebarOpen}>
        {!sidebarOpen && !windowChrome && (
          <Button
            ref={opener}
            variant="ghost"
            size="icon"
            className="sidebar-toggle"
            aria-label="Open sidebar"
            title="Open sidebar"
            aria-controls="workspace-sidebar"
            aria-expanded={false}
            onClick={() => toggleSidebar(true)}
          >
            <PanelLeft size={17} />
          </Button>
        )}
        {chatId && <ConversationHeader key={chatId} chatId={chatId} />}
        <Outlet />
      </main>
      {searchOpen && <SearchDialog onClose={() => setSearchOpen(false)} />}
    </div>
  );

  // On desktop the ChatGPT-style titlebar replaces the native window frame;
  // the floating sidebar toggle moves into the band.
  if (!windowChrome) return workspace;
  return (
    <div className="workspace-root desktop-chrome">
      <WindowTitlebar
        sidebarOpen={sidebarOpen}
        onToggleSidebar={() => toggleSidebar(!sidebarOpen)}
      />
      {workspace}
    </div>
  );
}
