import { useState } from 'react';
import { api } from '../api/client';
import { useToast } from '../context/ToastContext';

/** Create (no `member`) or edit a team member. Mount it only while open. */
export default function TeamMemberModal({ member, areas, users, onClose, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState({
    name: member?.name || '',
    jobTitle: member?.job_title || '',
    areaId: member?.area_id ? String(member.area_id) : '',
    email: member?.email || '',
    phone: member?.phone || '',
    userId: member?.user_id ? String(member.user_id) : '',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const field = (key) => ({
    id: `member-${key}`,
    value: form[key],
    onChange: (e) => setForm((f) => ({ ...f, [key]: e.target.value })),
    className: 'input',
  });

  // Inactive areas are not offered, except the one the member already has.
  const areaOptions = areas.filter((a) => a.active || a.id === member?.area_id);
  const currentAreaMissing = member?.area_id && !areas.some((a) => a.id === member.area_id);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) { setError('Informe o nome.'); return; }
    setError('');
    setSaving(true);
    const payload = { ...form, areaId: form.areaId ? Number(form.areaId) : null };
    // Only administrators receive the user list and may change the login.
    if (users) payload.userId = form.userId ? Number(form.userId) : null;
    else delete payload.userId;
    try {
      if (member) await api.patch(`/people/${member.id}`, payload);
      else await api.post('/people', payload);
      toast.success(member ? 'Cadastro atualizado.' : 'Pessoa cadastrada.');
      onSaved();
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4 py-8 overflow-y-auto">
      <div role="dialog" aria-modal="true" aria-labelledby="member-title" onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }} className="bg-white rounded-xl shadow-xl w-full max-w-lg p-6 my-auto">
        <h2 id="member-title" className="text-lg font-semibold text-gray-900 mb-4">{member ? 'Editar pessoa' : 'Nova pessoa'}</h2>
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          {error && <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">{error}</p>}
          <Field label="Nome *" htmlFor="member-name">
            <input {...field('name')} autoFocus required />
            {member && <p className="text-xs text-gray-500 mt-1">Ao mudar o nome, as ações desta pessoa também são atualizadas.</p>}
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Cargo" htmlFor="member-jobTitle">
              <input {...field('jobTitle')} maxLength={120} />
            </Field>
            <Field label="Área/Processo" htmlFor="member-areaId">
              <select {...field('areaId')}>
                <option value="">Sem área</option>
                {currentAreaMissing && <option value={member.area_id}>{member.area_name}</option>}
                {areaOptions.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </Field>
            <Field label="E-mail" htmlFor="member-email">
              <input {...field('email')} type="email" maxLength={200} />
            </Field>
            <Field label="Telefone" htmlFor="member-phone">
              <input {...field('phone')} type="tel" maxLength={30} placeholder="(00) 00000-0000" />
            </Field>
          </div>
          {users && (
            <Field label="Usuário do sistema" htmlFor="member-userId">
              <select {...field('userId')}>
                <option value="">Sem login</option>
                {users.filter((u) => u.active || u.id === member?.user_id).map((u) => <option key={u.id} value={u.id}>{u.name} ({u.email})</option>)}
              </select>
              <p className="text-xs text-gray-500 mt-1">Liga esta pessoa à conta com que ela entra no sistema. Não muda as permissões dela.</p>
            </Field>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-md text-sm font-medium border border-gray-300 text-gray-700 hover:bg-gray-50">Cancelar</button>
            <button type="submit" disabled={saving} className="px-4 py-2 rounded-md text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60">
              {saving ? 'Salvando...' : member ? 'Salvar alterações' : 'Adicionar'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function Field({ label, htmlFor, children }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="block text-sm font-medium text-gray-700 mb-1">{label}</label>
      {children}
    </div>
  );
}
