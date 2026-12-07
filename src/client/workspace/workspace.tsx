import { Menu } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router';
import { Button } from '../ui/button';
import { SearchDialog } from './search-dialog';
import { Sidebar } from './sidebar';

/** Sidebar plus the current page; Cmd/Ctrl+K opens search. */
export function Workspace() {
  const { pathname } = useLocation();
  // On small screens the sidebar is an overlay that closes on navigation, so
  // remember the page it was opened on rather than a plain flag.
  const [sidebarOpenOn, setSidebarOpenOn] = useState<string | null>(null);
  const sidebarOpen = sidebarOpenOn === pathname;
  const [searchOpen, setSearchOpen] = useState(false);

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

  return (
    <div className={`workspace${sidebarOpen ? ' sidebar-open' : ''}`}>
      <Sidebar onSearch={() => setSearchOpen(true)} />
      <div className="sidebar-scrim" onClick={() => setSidebarOpenOn(null)} />
      <main className="workspace-main">
        <Button
          variant="ghost"
          size="icon"
          className="sidebar-toggle"
          aria-label="Open sidebar"
          onClick={() => setSidebarOpenOn(pathname)}
        >
          <Menu size={18} />
        </Button>
        <Outlet />
      </main>
      {searchOpen && <SearchDialog onClose={() => setSearchOpen(false)} />}
    </div>
  );
}
