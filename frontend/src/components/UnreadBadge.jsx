export default function UnreadBadge({ count, className = '' }) {
  return (
    <span
      className={`min-w-5 h-5 px-1.5 rounded-full bg-red-600 text-white text-xs font-semibold inline-flex items-center justify-center shrink-0 ${className}`}
      aria-label={`${count} ${count === 1 ? 'mensagem não lida' : 'mensagens não lidas'}`}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}
