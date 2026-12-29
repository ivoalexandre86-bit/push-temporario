const rateLimit = require('express-rate-limit');

// Tight limiter for authentication endpoints to slow down credential stuffing / brute force.
// (Relaxed automatically under NODE_ENV=test so functional test suites that legitimately
// log in as many different demo accounts aren't tripped up by IP-based throttling; the
// mechanism itself can still be exercised with a dedicated low-limit override if needed.)
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === 'test' ? 100000 : (Number(process.env.RATE_LIMIT_LOGIN_MAX) || 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Muitas tentativas de login. Tente novamente em alguns minutos.' },
});

// "Esqueci minha senha": each request may send an e-mail, so it gets its own,
// stricter budget (separate from the login counter).
const passwordResetLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === 'test' ? 100000 : (Number(process.env.RATE_LIMIT_PASSWORD_RESET_MAX) || 5),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Muitas solicitações de redefinição de senha. Tente novamente em alguns minutos.' },
});

// Looser general-purpose limiter for the whole API, except the chat: each
// message makes every participant's browser fetch it, so an office sharing one
// IP would use up this budget and lock everyone out of the rest of the system.
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  skip: (req) => req.path.startsWith('/chat/'),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Muitas requisições. Tente novamente em instantes.' },
});

// Chat: per signed-in user instead of per IP. Must run after authenticate().
const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  keyGenerator: (req) => `user-${req.user.id}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Muitas mensagens em pouco tempo. Tente novamente em instantes.' },
});

module.exports = { loginLimiter, passwordResetLimiter, apiLimiter, chatLimiter };
