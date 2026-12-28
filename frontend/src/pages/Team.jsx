import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useToast } from '../context/ToastContext';
import { Loading, ErrorState } from '../components/Loading';
import SettingsHeader from '../components/SettingsHeader';
import TeamMemberModal from '../components/TeamMemberModal';
import TeamModal from '../components/TeamModal';
import { useAuth } from '../context/AuthContext';
import { PERMISSIONS } from '../utils/constants';
import { normalize } from '../utils/format';

/** Configurações > Equipe: the teams, and the responsáveis catalog with cargo, área, contact and login. */
export default function Team() {
  const toast = useToast();
  const { hasPermission } = useAuth();
  const canLinkUsers = hasPermission(PERMISSIONS.USERS_MANAGE);
  const [members, setMembers] = useState(null);
  const [teams, setTeams] = useState([]);
  const [users, setUsers] = useState(null); // null = may not link logins
  const [areas, setAreas] = useState([]);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('active');
  const [editing, setEditing] = useState(null); // null = closed, {} = new, member = edit
  const [editingTeam, setEditingTeam] = useState(null); // same, for teams

  const load = () => {
    Promise.all([api.get('/people/team'), api.get('/teams')])
      .then(([p, t]) => { setMembers(p.items || []); setTeams(t.items || []); })
      .catch((e) => setError(e.message));
  };
  useEffect(() => {
    load();
    api.get('/areas').then((d) => setAreas(d.items || [])).catch((e) => setError(e.message));
    if (canLinkUsers) api.get('/users').then((d) => setUsers(d.items || [])).catch((e) => setError(e.message));
  }, [canLinkUsers]);

  const toggleActive = async (endpoint, m) => {
    try {
      await api.patch(`${endpoint}/${m.id}`, { active: !m.active });
      toast.success(m.active ? `${m.name}: cadastro inativado.` : `${m.name}: cadastro reativado.`);
      load();
    } catch (err) { toast.error(err.message); }
  };

  const teamNames = (m) => teams.filter((t) => t.active && t.members.some((p) => p.id === m.id)).map((t) => t.name).join(', ');

  const term = normalize(search.trim());
  const visible = (members || []).filter((m) => (status === 'all' || !!m.active === (status === 'active'))
    && (!term || [m.name, m.job_title, m.area_name, m.email, m.phone, teamNames(m)].some((v) => normalize(v).includes(term))));

  return (
    <div>
      <SettingsHeader />
      {error && <ErrorState message={error} />}
      {!members && !error && <Loading />}
      {members && (
        <section aria-labelledby="teams-title" className="mb-8">
          <div className="flex items-center justify-between gap-3 mb-3">
            <h2 id="teams-title" className="text-base font-semibold text-gray-900">Equipes</h2>
            <button onClick={() => setEditingTeam({})} className="px-3 py-2 rounded-md bg-blue-600 text-white text-sm font-medium hover:bg-blue-700">+ Nova equipe</button>
          </div>
          {teams.length === 0 && <p className="bg-white border border-[var(--color-border)] rounded-xl p-4 text-sm text-gray-500">Nenhuma equipe criada. Crie uma e escolha as pessoas que fazem parte dela.</p>}
          <ul className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {teams.map((t) => (
              <li key={t.id} className="bg-white border border-[var(--color-border)] rounded-xl p-4 flex flex-col gap-3 text-sm">
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-gray-900 break-words">{t.name}{!t.active && <InactiveTag />}</p>
                  <p className="text-xs text-gray-500 mb-1">{t.members.length === 1 ? '1 pessoa' : `${t.members.length} pessoas`}</p>
                  <p className="text-gray-600 break-words">{t.members.map((p) => (p.active ? p.name : `${p.name} (inativo)`)).join(', ')}</p>
                </div>
                <RowButtons item={t} onEdit={() => setEditingTeam(t)} onToggle={() => toggleActive('/teams', t)} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <h2 className="text-base font-semibold text-gray-900 mb-1">Pessoas</h2>
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <p className="text-sm text-gray-500 max-w-2xl">
          Quem está ativo aqui aparece como responsável nas ações. Inativar mantém o histórico. O cadastro não cria login no sistema.
        </p>
        <button onClick={() => setEditing({})} className="px-3 py-2 rounded-md bg-blue-600 text-white text-sm font-medium hover:bg-blue-700">+ Nova pessoa</button>
      </div>

      <div className="flex flex-wrap items-center gap-2 mb-3">
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar por nome, cargo, área ou contato" aria-label="Buscar na equipe" className="input flex-1 min-w-52 sm:max-w-sm" />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Situação" className="input !w-auto">
          <option value="active">Ativos</option>
          <option value="inactive">Inativos</option>
          <option value="all">Todos</option>
        </select>
        {members && <span className="text-xs text-gray-500">{members.filter((m) => m.active).length} ativos de {members.length}</span>}
      </div>

      {members && (
        <ul className="bg-white border border-[var(--color-border)] rounded-xl divide-y divide-gray-100">
          {visible.length === 0 && <li className="p-4 text-sm text-gray-500">Nenhuma pessoa encontrada.</li>}
          {visible.map((m) => (
            <li key={m.id} className="p-4 grid grid-cols-1 md:grid-cols-[2fr_1.5fr_2fr_auto] gap-x-4 gap-y-2 md:items-center text-sm">
              <div className="min-w-0">
                <p className="font-medium text-gray-900 break-words">
                  {m.name}
                  {!m.active && <InactiveTag />}
                </p>
                <p className="text-gray-500 break-words">{m.job_title || 'Sem cargo'}</p>
              </div>
              <div className="min-w-0 text-gray-600 break-words">
                <p>{m.area_name || 'Sem área'}</p>
                {teamNames(m) && <p className="text-xs text-gray-500">Equipe: {teamNames(m)}</p>}
              </div>
              <div className="min-w-0 text-gray-600 break-words">
                {m.email && <a href={`mailto:${m.email}`} className="block text-blue-600 hover:underline break-all">{m.email}</a>}
                {m.phone && <p>{m.phone}</p>}
                {!m.email && !m.phone && <p>Sem contato</p>}
                {m.user_name && <p className="text-xs text-gray-500">Login: {m.user_name}</p>}
              </div>
              <RowButtons item={m} onEdit={() => setEditing(m)} onToggle={() => toggleActive('/people', m)} />
            </li>
          ))}
        </ul>
      )}

      {editing && (
        <TeamMemberModal
          member={editing.id ? editing : null}
          areas={areas}
          users={users}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load(); }}
        />
      )}

      {editingTeam && (
        <TeamModal
          team={editingTeam.id ? editingTeam : null}
          people={members}
          onClose={() => setEditingTeam(null)}
          onSaved={() => { setEditingTeam(null); load(); }}
        />
      )}
    </div>
  );
}

function InactiveTag() {
  return <span className="ml-2 px-2 py-0.5 rounded-full bg-gray-100 text-xs font-normal text-gray-600">Inativo</span>;
}

function RowButtons({ item, onEdit, onToggle }) {
  const toggleLabel = item.active ? 'Inativar' : 'Reativar';
  return (
    <div className="flex gap-2">
      <button onClick={onEdit} aria-label={`Editar ${item.name}`} className="px-3 py-1.5 rounded-md border border-gray-300 text-xs text-gray-700 hover:bg-gray-50">Editar</button>
      <button onClick={onToggle} aria-label={`${toggleLabel} ${item.name}`} className="w-20 py-1.5 rounded-md border border-gray-300 text-xs text-gray-700 hover:bg-gray-50">{toggleLabel}</button>
    </div>
  );
}
