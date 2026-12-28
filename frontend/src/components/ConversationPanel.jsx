import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useChat } from '../context/ChatContext';
import { useToast } from '../context/ToastContext';
import { formatDate } from '../utils/format';
import { CONVERSATION_KINDS, formatTime, localDay } from '../utils/chat';
import ConfirmDialog from './ConfirmDialog';
import { Loading, ErrorState } from './Loading';

const MAX_LENGTH = 4000; // same limit as the API
const NEAR_BOTTOM_PX = 80;

/** Joins the latest page with what is already on screen (older pages included). */
function mergeLatest(current, page) {
  const newest = current.items.at(-1);
  const gap = page.hasMore && newest && page.items[0].id > newest.id;
  if (!newest || gap) return page;
  const byId = new Map([...current.items, ...page.items].map((m) => [m.id, m]));
  return { items: [...byId.values()].sort((a, b) => a.id - b.id), hasMore: current.hasMore };
}

/** One open conversation. Mount with key={id} so each conversation starts clean. */
export default function ConversationPanel({ id }) {
  const { user } = useAuth();
  const { subscribe } = useChat();
  const toast = useToast();
  const [conversation, setConversation] = useState(null);
  const [messages, setMessages] = useState({ items: [], hasMore: false });
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [showPeople, setShowPeople] = useState(false);
  const [toDelete, setToDelete] = useState(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const atBottom = useRef(true);
  const previousHeight = useRef(null); // set while older messages are being added on top
  const lastRead = useRef(0);

  /** Loads the latest messages and, unless `onlyMessages`, the title and participants. */
  const load = useCallback(async ({ onlyMessages = false } = {}) => {
    try {
      const [page, info] = await Promise.all([
        api.get(`/chat/conversations/${id}/messages`),
        onlyMessages ? null : api.get(`/chat/conversations/${id}`),
      ]);
      if (info) setConversation(info);
      setMessages((current) => mergeLatest(current, page));
      setError('');
    } catch (err) {
      // A failed refresh keeps what is on screen, unless access was lost.
      setConversation((current) => {
        if (current && err.status !== 404) return current;
        setError(err.message);
        return null;
      });
    }
  }, [id]);

  useEffect(() => {
    load();
    return subscribe((event) => {
      if (event && event.conversationId !== id) return;
      if (event?.type === 'read') return;
      if (event?.type === 'deleted') {
        setMessages((current) => ({
          ...current,
          items: current.items.map((m) => (m.id === event.messageId ? { ...m, body: '', deleted: true } : m)),
        }));
        return;
      }
      load({ onlyMessages: !!event });
    });
  }, [id, load, subscribe]);

  const newestId = messages.items.at(-1)?.id;

  // Reading = the conversation is open on a visible tab.
  useEffect(() => {
    const markRead = () => {
      if (!newestId || newestId <= lastRead.current || document.visibilityState !== 'visible') return;
      lastRead.current = newestId;
      api.post(`/chat/conversations/${id}/read`, { messageId: newestId }).catch(() => { lastRead.current = 0; }); // the "read" notice updates the counters
    };
    markRead();
    document.addEventListener('visibilitychange', markRead);
    return () => document.removeEventListener('visibilitychange', markRead);
  }, [id, newestId]);

  // Follow new messages only when already at the end; keep the reading position otherwise.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (previousHeight.current !== null) {
      list.scrollTop += list.scrollHeight - previousHeight.current;
      previousHeight.current = null;
    } else if (atBottom.current) {
      list.scrollTop = list.scrollHeight;
    }
  }, [messages, conversation]);

  const onScroll = () => {
    const list = listRef.current;
    atBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight < NEAR_BOTTOM_PX;
  };

  const loadOlder = async () => {
    setLoadingOlder(true);
    try {
      const page = await api.get(`/chat/conversations/${id}/messages?before=${messages.items[0].id}`);
      previousHeight.current = listRef.current.scrollHeight;
      setMessages((current) => ({ items: [...page.items, ...current.items], hasMore: page.hasMore }));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoadingOlder(false);
    }
  };

  const send = async (e) => {
    e?.preventDefault();
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const message = await api.post(`/chat/conversations/${id}/messages`, { body });
      atBottom.current = true;
      setDraft('');
      setMessages((current) => mergeLatest(current, { items: [message], hasMore: false }));
    } catch (err) {
      toast.error(err.message); // the text stays in the box
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  };

  const remove = async () => {
    const message = toDelete;
    setToDelete(null);
    try {
      await api.del(`/chat/conversations/${id}/messages/${message.id}`);
      setMessages((current) => ({
        ...current,
        items: current.items.map((m) => (m.id === message.id ? { ...m, body: '', deleted: true } : m)),
      }));
    } catch (err) {
      toast.error(err.message);
    }
  };

  if (error) {
    return (
      <div className="flex-1">
        <BackLink />
        <ErrorState message={error} onRetry={() => load()} />
      </div>
    );
  }
  if (!conversation) return <div className="flex-1"><Loading /></div>;

  const isGroup = conversation.kind !== 'DIRECT';

  return (
    <>
      <div className="px-4 py-3 border-b border-[var(--color-border)] flex items-center gap-3">
        <BackLink />
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-gray-900 truncate">
            {conversation.projectId ? <Link to={`/projetos/${conversation.projectId}`} className="hover:underline">{conversation.title}</Link> : conversation.title}
          </h2>
          <p className="text-xs text-gray-500">
            {CONVERSATION_KINDS[conversation.kind].label}
            {isGroup && (
              <>
                {' · '}
                <button onClick={() => setShowPeople((v) => !v)} aria-expanded={showPeople} className="underline hover:text-gray-700">
                  {conversation.participants.length} {conversation.participants.length === 1 ? 'participante' : 'participantes'}
                </button>
              </>
            )}
          </p>
          {isGroup && showPeople && (
            <p className="text-xs text-gray-600 mt-1 max-h-24 overflow-y-auto">{conversation.participants.map((p) => p.name).join(', ')}</p>
          )}
        </div>
      </div>

      <div ref={listRef} onScroll={onScroll} className="flex-1 min-h-0 overflow-y-auto scrollbar-thin px-4 py-3" role="log" aria-label="Mensagens">
        {messages.hasMore && (
          <div className="text-center mb-3">
            <button onClick={loadOlder} disabled={loadingOlder} className="px-3 py-1 rounded-md border border-gray-300 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50">
              {loadingOlder ? 'Carregando...' : 'Ver mensagens anteriores'}
            </button>
          </div>
        )}
        {messages.items.length === 0 && (
          <p className="text-sm text-gray-500 text-center py-10">Nenhuma mensagem ainda. Escreva a primeira.</p>
        )}
        {messages.items.map((m, i) => {
          const previous = messages.items[i - 1];
          const newDay = !previous || localDay(previous.createdAt) !== localDay(m.createdAt);
          return (
            <div key={m.id}>
              {newDay && <p className="text-center text-xs text-gray-500 my-3">{formatDate(localDay(m.createdAt))}</p>}
              <Message
                message={m}
                own={m.author.id === user.id}
                showAuthor={isGroup && (newDay || previous.author.id !== m.author.id)}
                onDelete={() => setToDelete(m)}
              />
            </div>
          );
        })}
      </div>

      {conversation.canSend ? (
        <form onSubmit={send} className="p-3 border-t border-[var(--color-border)] flex items-end gap-2">
          <textarea
            ref={inputRef}
            className="input resize-none"
            rows={2}
            maxLength={MAX_LENGTH}
            placeholder="Escreva uma mensagem"
            aria-label="Mensagem"
            title="Enter envia, Shift+Enter quebra a linha"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) send(e);
            }}
          />
          <button type="submit" disabled={sending || !draft.trim()} className="px-4 py-2 rounded-md bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
            Enviar
          </button>
        </form>
      ) : (
        <p className="p-3 border-t border-[var(--color-border)] text-sm text-gray-500 text-center">Esta pessoa não está mais ativa no sistema.</p>
      )}

      <ConfirmDialog
        open={!!toDelete}
        title="Apagar mensagem?"
        description="O texto some para todos os participantes e não pode ser recuperado."
        confirmLabel="Apagar"
        danger
        onConfirm={remove}
        onCancel={() => setToDelete(null)}
      />
    </>
  );
}

function BackLink() {
  return <Link to="/conversas" aria-label="Voltar para a lista de conversas" className="md:hidden p-2 -m-2 text-gray-600">←</Link>;
}

function Message({ message, own, showAuthor, onDelete }) {
  return (
    <div className={`group flex items-center gap-2 mb-1.5 ${own ? 'justify-end' : ''}`}>
      {own && !message.deleted && (
        <button
          onClick={onDelete}
          className="text-xs text-gray-400 hover:text-red-600 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100"
        >
          Apagar
        </button>
      )}
      <div className={`max-w-[80%] rounded-xl px-3 py-2 text-sm ${own ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-800'}`}>
        {showAuthor && !own && <p className="text-xs font-semibold text-blue-700 mb-0.5">{message.author.name}</p>}
        {message.deleted
          ? <p className="italic opacity-75">Mensagem apagada</p>
          : <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{message.body}</p>}
        <p className={`text-[0.7rem] text-right mt-0.5 ${own ? 'text-white/75' : 'text-gray-500'}`}>{formatTime(message.createdAt)}</p>
      </div>
    </div>
  );
}
