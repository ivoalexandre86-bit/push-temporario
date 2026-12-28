export const CONVERSATION_KINDS = {
  DIRECT: { label: 'Conversa particular', icon: '👤' },
  TEAM: { label: 'Equipe', icon: '👥' },
  PROJECT: { label: 'Projeto', icon: '🗂️' },
};

/** YYYY-MM-DD of an instant in the browser's time zone. */
export function localDay(iso) {
  const d = new Date(iso);
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

export function formatTime(iso) {
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
