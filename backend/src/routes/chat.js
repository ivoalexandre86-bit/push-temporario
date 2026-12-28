const express = require('express');
const { z } = require('zod');
const db = require('../db/connection');
const { authenticate } = require('../middleware/auth');
const { chatLimiter } = require('../middleware/rateLimiters');
const { AppError } = require('../middleware/errorHandler');
const chat = require('../services/chatService');
const chatEvents = require('../services/chatEvents');

// Every role can chat, including the read-only ones: messages are not business
// data. Messages are deliberately left out of the audit log, which
// administrators and auditors read.
const router = express.Router();
router.use(authenticate, chatLimiter);

const PAGE_SIZE = 50;
const MAX_LENGTH = 4000;

const idSchema = z.coerce.number().int().positive().max(2147483647);

async function loadConversation(req) {
  const id = idSchema.safeParse(req.params.id);
  const conversation = id.success ? await chat.getConversation(req.user, id.data) : null;
  // Same answer whether it doesn't exist or belongs to other people.
  if (!conversation) throw new AppError(404, 'NOT_FOUND', 'Conversa não encontrada.');
  return conversation;
}

async function notifyParticipants(conversationId, event) {
  const users = await chat.participants(conversationId);
  chatEvents.publish(users.map((u) => u.id), { ...event, conversationId });
}

const shapeMessage = (m) => ({
  id: m.id,
  body: m.body,
  deleted: !!m.deleted_at,
  createdAt: m.created_at,
  author: { id: m.author_id, name: m.author_name },
});

router.get('/events', (req, res) => chatEvents.subscribe(req.user.id, res));

router.get('/contacts', async (req, res, next) => {
  try {
    res.json(await chat.contacts(req.user));
  } catch (err) { next(err); }
});

router.get('/conversations', async (req, res, next) => {
  try {
    res.json({ items: await chat.listConversations(req.user) });
  } catch (err) { next(err); }
});

const openSchema = z.object({
  userId: idSchema.optional(),
  projectId: idSchema.optional(),
  teamId: idSchema.optional(),
}).refine((b) => Object.values(b).filter((v) => v !== undefined).length === 1, {
  message: 'Escolha uma pessoa, uma equipe ou um projeto.',
});

/** Opens the conversation with a person, team or project, creating it on first use. */
router.post('/conversations', async (req, res, next) => {
  try {
    const { userId, projectId, teamId } = openSchema.parse(req.body);
    const available = await chat.contacts(req.user);
    const has = (list, id) => list.some((item) => item.id === id);
    let id;
    if (userId) {
      if (!has(available.users, userId)) throw new AppError(404, 'NOT_FOUND', 'Usuário não encontrado ou inativo.');
      id = await chat.findOrCreate('DIRECT', { userIds: [req.user.id, userId] });
    } else if (projectId) {
      if (!has(available.projects, projectId)) throw new AppError(403, 'FORBIDDEN', 'Projeto inativo ou sem acesso para você.');
      id = await chat.findOrCreate('PROJECT', { projectId });
    } else {
      if (!has(available.teams, teamId)) throw new AppError(403, 'FORBIDDEN', 'Você não participa desta equipe.');
      id = await chat.findOrCreate('TEAM', { teamId });
    }
    res.json(await chat.getConversation(req.user, id));
  } catch (err) { next(err); }
});

router.get('/conversations/:id', async (req, res, next) => {
  try {
    const conversation = await loadConversation(req);
    res.json({ ...conversation, participants: await chat.participants(conversation.id) });
  } catch (err) { next(err); }
});

/** Latest messages, oldest first; ?before=<message id> goes back in the history. */
router.get('/conversations/:id/messages', async (req, res, next) => {
  try {
    const { id } = await loadConversation(req);
    const before = req.query.before === undefined ? null : idSchema.parse(req.query.before);
    const rows = await db.all(`
      SELECT m.*, u.name AS author_name
      FROM chat_messages m JOIN users u ON u.id = m.author_id
      WHERE m.conversation_id = ? ${before ? 'AND m.id < ?' : ''}
      ORDER BY m.id DESC LIMIT ${PAGE_SIZE + 1}
    `, id, ...(before ? [before] : []));
    res.json({ items: rows.slice(0, PAGE_SIZE).reverse().map(shapeMessage), hasMore: rows.length > PAGE_SIZE });
  } catch (err) { next(err); }
});

const messageSchema = z.object({
  body: z.string({ error: 'Escreva uma mensagem.' }).trim()
    .min(1, 'Escreva uma mensagem.')
    .max(MAX_LENGTH, `A mensagem deve ter no máximo ${MAX_LENGTH} caracteres.`),
});

const markRead = (conversationId, userId, messageId) => db.run(`
  INSERT INTO chat_reads (conversation_id, user_id, last_read_id) VALUES (?, ?, ?)
  ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_id = GREATEST(chat_reads.last_read_id, EXCLUDED.last_read_id)
`, conversationId, userId, messageId);

router.post('/conversations/:id/messages', async (req, res, next) => {
  try {
    const conversation = await loadConversation(req);
    const { body } = messageSchema.parse(req.body);
    if (!conversation.canSend) throw new AppError(409, 'USER_INACTIVE', 'Esta pessoa não está mais ativa no sistema.');
    const { rows: [message] } = await db.run(
      'INSERT INTO chat_messages (conversation_id, author_id, body) VALUES (?, ?, ?) RETURNING *',
      conversation.id, req.user.id, body
    );
    await notifyParticipants(conversation.id, { type: 'message' });
    res.status(201).json(shapeMessage({ ...message, author_name: req.user.name }));
  } catch (err) { next(err); }
});

/** Marks the conversation as read up to a message. */
router.post('/conversations/:id/read', async (req, res, next) => {
  try {
    const { id } = await loadConversation(req);
    const { messageId } = z.object({ messageId: idSchema }).parse(req.body);
    const message = await db.get('SELECT id FROM chat_messages WHERE id = ? AND conversation_id = ?', messageId, id);
    if (!message) throw new AppError(404, 'NOT_FOUND', 'Mensagem não encontrada.');
    await markRead(id, req.user.id, messageId);
    chatEvents.publish([req.user.id], { type: 'read', conversationId: id }); // the user's other tabs/devices
    res.json({ ok: true });
  } catch (err) { next(err); }
});

/** Authors can delete their own messages; the text is erased from the database. */
router.delete('/conversations/:id/messages/:messageId', async (req, res, next) => {
  try {
    const { id } = await loadConversation(req);
    const messageId = idSchema.parse(req.params.messageId);
    const message = await db.get('SELECT * FROM chat_messages WHERE id = ? AND conversation_id = ?', messageId, id);
    if (!message) throw new AppError(404, 'NOT_FOUND', 'Mensagem não encontrada.');
    if (message.author_id !== req.user.id) throw new AppError(403, 'FORBIDDEN', 'Você só pode apagar as suas mensagens.');
    await db.run("UPDATE chat_messages SET body = '', deleted_at = ? WHERE id = ? AND deleted_at IS NULL", new Date().toISOString(), messageId);
    await notifyParticipants(id, { type: 'deleted', messageId });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

module.exports = router;
