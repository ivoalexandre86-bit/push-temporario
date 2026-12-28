import { NavLink } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { PERMISSIONS } from '../utils/constants';

const TABS = [
  { to: '/configuracoes', label: 'Aparência' },
  { to: '/configuracoes/equipe', label: 'Equipe', permission: PERMISSIONS.AREAS_MANAGE },
];

/** Title and section links shared by the Configurações pages. */
export default function SettingsHeader() {
  const { hasPermission } = useAuth();
  const tabs = TABS.filter((t) => !t.permission || hasPermission(t.permission));

  return (
    <>
      <h1 className="text-2xl font-bold text-gray-900 mb-3">Configurações</h1>
      {tabs.length > 1 && (
        <nav aria-label="Seções das configurações" className="flex gap-1 border-b border-[var(--color-border)] mb-5">
          {tabs.map((t) => (
            <NavLink
              key={t.to}
              to={t.to}
              end
              className={({ isActive }) => `px-4 py-2 -mb-px border-b-2 text-sm font-medium ${
                isActive ? 'border-blue-600 text-blue-700' : 'border-transparent text-gray-600 hover:text-gray-900'
              }`}
            >
              {t.label}
            </NavLink>
          ))}
        </nav>
      )}
    </>
  );
}
