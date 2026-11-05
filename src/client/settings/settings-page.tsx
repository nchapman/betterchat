import { Link, Navigate, useParams } from 'react-router';
import { useUser } from '../api/queries';
import { AccountSettings } from './account-settings';
import { DataSettings } from './data-settings';
import { MembersSettings } from './members-settings';
import { ModelsSettings } from './models-settings';
import { ToolsSettings } from './tools-settings';

const sections = [
  {
    id: 'account',
    label: 'Account',
    Component: AccountSettings,
    ownerOnly: false,
  },
  { id: 'models', label: 'Models', Component: ModelsSettings, ownerOnly: true },
  { id: 'tools', label: 'Tools', Component: ToolsSettings, ownerOnly: false },
  {
    id: 'members',
    label: 'Members',
    Component: MembersSettings,
    ownerOnly: true,
  },
  { id: 'data', label: 'Data', Component: DataSettings, ownerOnly: false },
];

/** `/settings/:section`: one page per settings area. */
export function SettingsPage() {
  const user = useUser();
  const { section = 'account' } = useParams();
  const visible = sections.filter((s) => !s.ownerOnly || user.role === 'owner');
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
            {s.label}
          </Link>
        ))}
      </nav>
      <current.Component />
    </div>
  );
}
