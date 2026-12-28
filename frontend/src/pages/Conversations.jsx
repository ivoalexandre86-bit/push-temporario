import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useChat } from '../context/ChatContext';
import { formatDate } from '../utils/format';
import { CONVERSATION_KINDS, formatTime, localDay } from '../utils/chat';
import ConversationPanel from '../components/ConversationPanel';
import NewConversationModal from '../components/NewConversationModal';
import UnreadBadge from '../components/UnreadBadge';
import { Loading, ErrorState } from '../components/Loading';

export default function Conversations() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { conversations, error, refresh } = useChat();
  const [showNew, setShowNew] = useState(false);
  const openId = id ? Number(id) : null;

  return (
    // Fills the screen below the header; only the lists inside scroll.
    <div className="h-[calc(100dvh-5.5rem)] md:h-[calc(100dvh-6.5rem)] flex bg-white border border-[var(--color-border)] rounded-xl overflow-hidden">
      <section className={`${openId ? 'hidden md:flex' : 'flex'} flex-col w-full md:w-80 shrink-0 md:border-r border-[var(--color-border)]`} aria-label="Lista de conversas">
        <div className="px-4 py-3 border-b border-[var(--color-border)] flex items-center justify-between gap-2">
          <h1 className="text-lg font-bold text-gray-900">Conversas</h1>
          <button onClick={() => setShowNew(true)} className="px-3 py-1.5 rounded-md bg-blue-600 text-white text-sm font-medium hover:bg-blue-700">
            + Nova
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto scrollbar-thin">
          {!conversations && (error ? <ErrorState message={error} onRetry={refresh} /> : <Loading />)}
          {conversations?.length === 0 && (
            <p className="text-sm text-gray-500 text-center py-10 px-6">Nenhuma conversa ainda. Clique em “+ Nova” para falar com uma pessoa, uma equipe ou um projeto.</p>
          )}
          <ul>
            {conversations?.map((c) => (
              <ConversationItem key={c.id} conversation={c} active={c.id === openId} userId={user.id} />
            ))}
          </ul>
        </div>
      </section>

      <section className={`${openId ? 'flex' : 'hidden md:flex'} flex-1 min-w-0 flex-col`} aria-label="Conversa aberta">
        {openId
          ? <ConversationPanel key={openId} id={openId} />
          : <p className="m-auto text-sm text-gray-500">Escolha uma conversa ao lado ou comece uma nova.</p>}
      </section>

      {showNew && (
        <NewConversationModal
          onClose={() => setShowNew(false)}
          onOpened={(conversation) => { setShowNew(false); navigate(`/conversas/${conversation.id}`); }}
        />
      )}
    </div>
  );
}

function ConversationItem({ conversation, active, userId }) {
  const { lastMessage, unread } = conversation;
  const today = localDay(new Date().toISOString());
  const day = localDay(lastMessage.createdAt);
  let prefix = '';
  if (lastMessage.author.id === userId) prefix = 'Você: ';
  else if (conversation.kind !== 'DIRECT') prefix = `${lastMessage.author.name.split(' ')[0]}: `;

  return (
    <li>
      <Link
        to={`/conversas/${conversation.id}`}
        aria-current={active ? 'page' : undefined}
        className={`flex items-center gap-3 px-4 py-3 border-b border-[var(--color-border)] ${active ? 'bg-blue-50' : 'hover:bg-gray-50'}`}
      >
        <span title={CONVERSATION_KINDS[conversation.kind].label} aria-hidden="true">{CONVERSATION_KINDS[conversation.kind].icon}</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className={`text-sm truncate text-gray-900 ${unread ? 'font-bold' : 'font-medium'}`}>{conversation.title}</span>
            <span className="text-xs text-gray-500 shrink-0">{day === today ? formatTime(lastMessage.createdAt) : formatDate(day)}</span>
          </span>
          <span className="flex items-center justify-between gap-2">
            <span className="text-xs text-gray-500 truncate">{prefix}{lastMessage.deleted ? 'Mensagem apagada' : lastMessage.body}</span>
            {unread > 0 && <UnreadBadge count={unread} />}
          </span>
        </span>
      </Link>
    </li>
  );
}
