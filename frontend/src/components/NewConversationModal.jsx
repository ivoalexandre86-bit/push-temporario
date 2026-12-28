import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useToast } from '../context/ToastContext';
import { Loading, ErrorState } from './Loading';

const TABS = [
  { key: 'users', label: 'Pessoas', field: 'userId', empty: 'Nenhuma outra pessoa ativa no sistema.' },
  { key: 'teams', label: 'Equipes', field: 'teamId', empty: 'Você ainda não participa de nenhuma equipe. As equipes são cadastradas em Configurações, e cada membro precisa estar ligado ao seu login.' },
  { key: 'projects', label: 'Projetos', field: 'projectId', empty: 'Você não tem acesso a nenhum projeto ativo.' },
];

const normalize = (text) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** Picks a person, team or project and opens its conversation. */
export default function NewConversationModal({ onClose, onOpened }) {
  const toast = useToast();
  const [contacts, setContacts] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState(TABS[0]);
  const [search, setSearch] = useState('');
  const [opening, setOpening] = useState(false);

  useEffect(() => {
    api.get('/chat/contacts').then(setContacts).catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const open = async (item) => {
    setOpening(true);
    try {
      onOpened(await api.post('/chat/conversations', { [tab.field]: item.id }));
    } catch (err) {
      toast.error(err.message);
      setOpening(false);
    }
  };

  const all = contacts?.[tab.key] || [];
  const items = all.filter((i) => normalize(i.name).includes(normalize(search.trim())));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4" role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-conversation-title"
        className="bg-white rounded-xl shadow-xl w-full max-w-md p-5 flex flex-col h-[32rem] max-h-[90dvh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h2 id="new-conversation-title" className="text-lg font-semibold text-gray-900">Nova conversa</h2>
          <button onClick={onClose} aria-label="Fechar" className="p-1 text-xl leading-none text-gray-500 hover:text-gray-800">×</button>
        </div>
        <div className="flex gap-1 mb-3">
          {TABS.map((t) => (
            <button
              key={t.key}
              aria-pressed={t === tab}
              onClick={() => setTab(t)}
              className={`flex-1 px-3 py-1.5 rounded-md text-sm font-medium ${t === tab ? 'bg-blue-50 text-blue-700' : 'text-gray-600 hover:bg-gray-50'}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <input
          autoFocus
          className="input mb-2"
          placeholder="Buscar pelo nome"
          aria-label="Buscar pelo nome"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin">
          {error && <ErrorState message={error} />}
          {!error && !contacts && <Loading />}
          {contacts && items.length === 0 && (
            <p className="text-sm text-gray-500 text-center py-8 px-4">{all.length ? 'Nenhum nome encontrado.' : tab.empty}</p>
          )}
          <ul>
            {items.map((item) => (
              <li key={item.id}>
                <button disabled={opening} onClick={() => open(item)} className="w-full text-left px-3 py-2 rounded-md text-sm text-gray-800 hover:bg-gray-50 disabled:opacity-50">
                  {item.name}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
