// Who takes part in each conversation, and how conversations are listed.
//   DIRECT  - the two people. Nobody else reads it, not even an administrator.
//   PROJECT - everyone who can see the project (same rule as allowedProjectIds).
//   TEAM    - active members of the active team whose person is linked to a login.
const db = require('../db/connection');
const { allowedProjectIds, usersWithProjectAccess } = require('../middleware/rbac');
const { isDemoEmail, demoLoginAllowed } = require('../config');

const TEAM_MEMBERS_FROM = `
  team_members tm
  JOIN teams t ON t.id = tm.team_id AND t.active = 1
  JOIN people pe ON pe.id = tm.person_id AND pe.active = 1
  JOIN users u ON u.id = pe.user_id AND u.active = 1`;

const canSignIn = (user) => !isDemoEmail(user.email) || demoLoginAllowed();
const publicUser = ({ id, name }) => ({ id, name });

/** SQL condition (over alias c) + params selecting the conversations `user` takes part in. */
async function accessCondition(user) {
  const projectIds = await allowedProjectIds(user);
  const params = [user.id];
  let project = 'TRUE';
  if (projectIds !== null) {
    project = projectIds.length ? `c.project_id IN (${projectIds.map(() => '?').join(',')})` : 'FALSE';
    params.push(...projectIds);
  }
  params.push(user.id);
  return {
    sql: `(
      (c.kind = 'DIRECT' AND ? IN (c.user_a_id, c.user_b_id))
      OR (c.kind = 'PROJECT' AND ${project})
      OR (c.kind = 'TEAM' AND c.team_id IN (SELECT tm.team_id FROM ${TEAM_MEMBERS_FROM} WHERE u.id = ?))
    )`,
    params,
  };
}

/** Conversations of `user`, most recent first: those with messages, or just `id` (even if empty). */
async function listConversations(user, { id } = {}) {
  const access = await accessCondition(user);
  const rows = await db.all(`
    SELECT c.id, c.kind, c.project_id, c.team_id,
      other.id AS other_id, other.active AS other_active,
      COALESCE(other.name, p.name, tt.name) AS title,
      m.id AS last_id, m.body AS last_body, m.created_at AS last_at, m.deleted_at AS last_deleted_at,
      m.author_id AS last_author_id, ma.name AS last_author_name,
      (SELECT COUNT(*) FROM chat_messages x
        WHERE x.conversation_id = c.id AND x.author_id <> ? AND x.deleted_at IS NULL AND x.id > COALESCE(r.last_read_id, 0)) AS unread
    FROM chat_conversations c
    LEFT JOIN users other ON other.id = CASE WHEN c.user_a_id = ? THEN c.user_b_id ELSE c.user_a_id END
    LEFT JOIN projects p ON p.id = c.project_id
    LEFT JOIN teams tt ON tt.id = c.team_id
    LEFT JOIN chat_reads r ON r.conversation_id = c.id AND r.user_id = ?
    LEFT JOIN chat_messages m ON m.id = (SELECT MAX(id) FROM chat_messages WHERE conversation_id = c.id)
    LEFT JOIN users ma ON ma.id = m.author_id
    WHERE ${id ? 'c.id = ?' : 'm.id IS NOT NULL'} AND ${access.sql}
    ORDER BY m.id DESC NULLS LAST
  `, user.id, user.id, user.id, ...(id ? [id] : []), ...access.params);

  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
    projectId: r.project_id,
    teamId: r.team_id,
    canSend: r.kind !== 'DIRECT' || !!r.other_active,
    unread: r.unread,
    lastMessage: r.last_id && {
      id: r.last_id,
      body: r.last_body,
      deleted: !!r.last_deleted_at,
      createdAt: r.last_at,
      author: { id: r.last_author_id, name: r.last_author_name },
    },
  }));
}

/** The conversation if `user` takes part in it, otherwise undefined. */
async function getConversation(user, id) {
  return (await listConversations(user, { id }))[0];
}

/** Active users who take part in a conversation. */
async function participants(conversationId) {
  const c = await db.get('SELECT * FROM chat_conversations WHERE id = ?', conversationId);
  if (!c) return [];
  let users;
  if (c.kind === 'PROJECT') {
    users = await usersWithProjectAccess(c.project_id);
  } else if (c.kind === 'TEAM') {
    users = await db.all(`SELECT DISTINCT u.id, u.name, u.email FROM ${TEAM_MEMBERS_FROM} WHERE t.id = ? ORDER BY u.name`, c.team_id);
  } else {
    users = await db.all('SELECT id, name, email FROM users WHERE active = 1 AND id IN (?, ?) ORDER BY name', c.user_a_id, c.user_b_id);
  }
  return users.filter(canSignIn).map(publicUser);
}

/** People, teams and projects `user` can start a conversation with. */
async function contacts(user) {
  const users = (await db.all('SELECT id, name, email FROM users WHERE active = 1 AND id <> ? ORDER BY name', user.id))
    .filter(canSignIn).map(publicUser);
  const teams = await db.all(`SELECT DISTINCT t.id, t.name FROM ${TEAM_MEMBERS_FROM} WHERE u.id = ? ORDER BY t.name`, user.id);
  const ids = await allowedProjectIds(user);
  const projects = (await db.all('SELECT id, name FROM projects WHERE active = 1 ORDER BY name'))
    .filter((p) => ids === null || ids.includes(p.id));
  return { users, teams, projects };
}

/** Id of the conversation with a person, project or team (created on first use). */
async function findOrCreate(kind, { userIds, projectId, teamId }) {
  const [a, b] = userIds ? [...userIds].sort((x, y) => x - y) : [null, null];
  // Concurrent first opens: the unique constraints keep a single conversation.
  await db.run(
    'INSERT INTO chat_conversations (kind, user_a_id, user_b_id, project_id, team_id) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
    kind, a, b, projectId ?? null, teamId ?? null
  );
  const row = kind === 'DIRECT'
    ? await db.get('SELECT id FROM chat_conversations WHERE user_a_id = ? AND user_b_id = ?', a, b)
    : await db.get(`SELECT id FROM chat_conversations WHERE ${kind === 'PROJECT' ? 'project_id' : 'team_id'} = ?`, projectId ?? teamId);
  return row.id;
}

module.exports = { listConversations, getConversation, participants, contacts, findOrCreate };
