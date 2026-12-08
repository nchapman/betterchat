import {
  Database,
  Info,
  SlidersHorizontal,
  UserRound,
  UsersRound,
  Wrench,
} from 'lucide-react';
import { Link, Navigate, useParams } from 'react-router';
import { isDesktop } from '../api/connection';
import { useUser } from '../api/queries';
import { AboutSettings } from './about-settings';
import { AccountSettings } from './account-settings';
import { DataSettings } from './data-settings';
import { MembersSettings } from './members-settings';
import { ModelsSettings } from './models-settings';
import { ToolsSettings } from './tools-settings';

const sections = [
  {
    id: 'account',
    label: 'Account',
    Icon: UserRound,
    Component: AccountSettings,
    ownerOnly: false,
  },
  {
    id: 'models',
    label: 'Models',
    Icon: SlidersHorizontal,
    Component: ModelsSettings,
    ownerOnly: true,
  },
  {
    id: 'tools',
    label: 'Tools',
    Icon: Wrench,
    Component: ToolsSettings,
    ownerOnly: false,
  },
  {
    id: 'members',
    label: 'Members',
    Icon: UsersRound,
    Component: MembersSettings,
    ownerOnly: true,
  },
  {
    id: 'data',
    label: 'Data',
    Icon: Database,
    Component: DataSettings,
    ownerOnly: false,
  },
  {
    id: 'about',
    label: 'About',
    Icon: Info,
    Component: AboutSettings,
    ownerOnly: false,
    desktopOnly: true,
  },
];

/** `/settings/:section`: one page per settings area. */
export function SettingsPage() {
  const user = useUser();
  const { section = 'account' } = useParams();
  const visible = sections.filter(
    (s) =>
      (!s.ownerOnly || user.role === 'owner') &&
      (!s.desktopOnly || isDesktop()),
  );
  const current = visible.find((s) => s.id === section);
  if (!current) return <Navigate to="/settings" replace />;
  return (
    <div className="page settings-page">
      <h1>Settings</h1>
      <nav className="tabs" aria-label="Settings sections">
        {visible.map((s) => (
          <Link
            key={s.id}
            to={`/settings/${s.id}`}
            className={`tab${s === current ? ' active' : ''}`}
            aria-current={s === current ? 'page' : undefined}
          >
            <s.Icon size={15} aria-hidden="true" /> {s.label}
          </Link>
        ))}
      </nav>
      <div className="settings-panel">
        <current.Component />
      </div>
    </div>
  );
}
