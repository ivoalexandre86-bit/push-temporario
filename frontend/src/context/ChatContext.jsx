import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, BASE_URL } from '../api/client';

const ChatContext = createContext(null);

// New messages arrive as notices over a live connection; the slow refresh
// covers whatever happens while that connection is down.
const FALLBACK_REFRESH_MS = 60 * 1000;
const RECONNECT_MS = 15 * 1000;
// Notices come in bursts (new message, then its "read"): refresh the list once.
const BURST_MS = 300;

export function ChatProvider({ children }) {
  const [conversations, setConversations] = useState(null); // null = not loaded yet
  const [error, setError] = useState('');
  const listeners = useRef(new Set());
  const lastRequest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++lastRequest.current;
    try {
      const { items } = await api.get('/chat/conversations');
      if (request !== lastRequest.current) return; // a newer answer is on the way
      setConversations(items);
      setError('');
    } catch (err) {
      if (request === lastRequest.current) setError(err.message);
    }
  }, []);

  /** Calls `listener(event)` on every notice; event is null when anything may have changed. */
  const subscribe = useCallback((listener) => {
    listeners.current.add(listener);
    return () => listeners.current.delete(listener);
  }, []);

  useEffect(() => {
    let source;
    let reconnect;
    let burst = null;
    const announce = (event) => {
      burst ??= setTimeout(() => { burst = null; refresh(); }, BURST_MS);
      listeners.current.forEach((listener) => listener(event));
    };
    const connect = () => {
      source = new EventSource(`${BASE_URL}/chat/events`, { withCredentials: true });
      source.onopen = () => announce(null); // catch up on what was missed
      source.onmessage = (e) => announce(JSON.parse(e.data));
      source.onerror = () => {
        // The browser reconnects by itself unless the server refused (e.g. during a deploy).
        if (source.readyState === EventSource.CLOSED) reconnect = setTimeout(connect, RECONNECT_MS);
      };
    };
    refresh();
    connect();
    const interval = setInterval(() => announce(null), FALLBACK_REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') announce(null); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      source.close();
      clearTimeout(reconnect);
      clearTimeout(burst);
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh]);

  const value = useMemo(() => ({
    conversations,
    error,
    unreadTotal: (conversations || []).reduce((sum, c) => sum + c.unread, 0),
    refresh,
    subscribe,
  }), [conversations, error, refresh, subscribe]);

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChat() {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error('useChat must be used within ChatProvider');
  return ctx;
}
