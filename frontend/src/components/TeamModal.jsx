import { useState } from 'react';
import { api } from '../api/client';
import { useToast } from '../context/ToastContext';
import { normalize } from '../utils/format';

/** Create (no `team`) or edit a team: its name and who is in it. Mount it only while open. */
export default function TeamModal({ team, people, onClose, onSaved }) {
  const toast = useToast();
  const [name, setName] = useState(team?.name || '');
  const [memberIds, setMemberIds] = useState(() => (team?.members || []).map((p) => p.id));
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const term = normalize(search.trim());
  const visible = people.filter((p) => (p.active || memberIds.includes(p.id)) && (!term || normalize(p.name).includes(term)));
  const toggle = (id) => setMemberIds((ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]));

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!name.trim()) { setError('Informe o nome da equipe.'); return; }
    setError('');
    setSaving(true);
    try {
      if (team) await api.patch(`/teams/${team.id}`, { name, memberIds });
      else await api.post('/teams', { name, memberIds });
      toast.success(team ? 'Equipe atualizada.' : 'Equipe criada.');
      onSaved();
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4 py-8 overflow-y-auto">
      <div role="dialog" aria-modal="true" aria-labelledby="team-title" onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }} className="bg-white rounded-xl shadow-xl w-full max-w-lg p-6 my-auto">
        <h2 id="team-title" className="text-lg font-semibold text-gray-900 mb-4">{team ? 'Editar equipe' : 'Nova equipe'}</h2>
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          {error && <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">{error}</p>}
          <div>
            <label htmlFor="team-name" className="block text-sm font-medium text-gray-700 mb-1">Nome da equipe *</label>
            <input id="team-name" autoFocus required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} className="input" />
          </div>
          <fieldset>
            <legend className="text-sm font-medium text-gray-700 mb-1">Pessoas ({memberIds.length} na equipe)</legend>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar pessoa" aria-label="Buscar pessoa" className="input mb-2" />
            <div className="border border-gray-200 rounded-md max-h-64 overflow-y-auto scrollbar-thin">
              {visible.length === 0 && <p className="p-3 text-sm text-gray-500">Nenhuma pessoa encontrada.</p>}
              {visible.map((p) => (
                <label key={p.id} className="flex items-center gap-2 px-3 py-2 text-sm text-gray-800 hover:bg-gray-50 cursor-pointer">
                  <input type="checkbox" checked={memberIds.includes(p.id)} onChange={() => toggle(p.id)} className="rounded border-gray-300 text-blue-600" />
                  <span className="min-w-0 break-words">{p.name}{!p.active && ' (inativo)'}{p.job_title && <span className="text-gray-500"> · {p.job_title}</span>}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-md text-sm font-medium border border-gray-300 text-gray-700 hover:bg-gray-50">Cancelar</button>
            <button type="submit" disabled={saving} className="px-4 py-2 rounded-md text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60">
              {saving ? 'Salvando...' : team ? 'Salvar alterações' : 'Criar equipe'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
