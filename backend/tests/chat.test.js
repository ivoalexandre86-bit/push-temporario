const request = require('supertest');
const { initTestDb, closeTestDb, getDb, getApp, login, withAuth, createProject, createUser, scopeUserToProject } = require('./helpers');

// Who may read and write each conversation: the two people (DIRECT), whoever
// sees the project (PROJECT), the linked members of the team (TEAM).
let app, db, server;
let project, otherProject, team;
let admin, ana, bruno, carla; // { id, cookie }

const get = (user, path) => withAuth(request(app).get(`/api/chat${path}`), user.cookie);
const post = (user, path, body) => withAuth(request(app).post(`/api/chat${path}`), user.cookie).send(body);
const del = (user, path) => withAuth(request(app).delete(`/api/chat${path}`), user.cookie);
const open = async (user, target) => (await post(user, '/conversations', target)).body.id;
const say = async (user, id, body) => (await post(user, `/conversations/${id}/messages`, { body })).body;
const unreadOf = async (user, id) => (await get(user, '/conversations')).body.items.find((c) => c.id === id)?.unread;

async function createLoggedUser(name, roleKey) {
  const email = `${name.toLowerCase()}.chat@test.local`;
  const id = await createUser(db, { name, email, roleKey });
  return { id, name, email, cookie: (await login(app, email)).cookie };
}

async function addToTeam(teamId, user) {
  const { lastInsertRowid: personId } = await db.run('INSERT INTO people (name, user_id) VALUES (?, ?) RETURNING id', `Pessoa ${user.name}`, user.id);
  await db.run('INSERT INTO team_members (team_id, person_id) VALUES (?, ?)', teamId, personId);
  return personId;
}

beforeAll(async () => {
  await initTestDb();
  db = getDb();
  app = getApp();
  project = await createProject(db, 'Projeto Chat');
  otherProject = await createProject(db, 'Projeto Restrito');
  const session = await login(app, 'admin@projetos.local');
  admin = { id: session.user.id, cookie: session.cookie };
  ana = await createLoggedUser('Ana', 'CONTRIBUTOR');
  bruno = await createLoggedUser('Bruno', 'VIEWER');
  carla = await createLoggedUser('Carla', 'CONTRIBUTOR');
  await scopeUserToProject(db, ana.id, project);
  await scopeUserToProject(db, bruno.id, project);
  team = (await db.run('INSERT INTO teams (name) VALUES (?) RETURNING id', 'Equipe Chat')).lastInsertRowid;
  await addToTeam(team, ana);
});

afterAll(async () => {
  if (server) { server.closeAllConnections(); server.close(); }
  await closeTestDb();
});

describe('Direct conversations', () => {
  it('requires a session', async () => {
    expect((await request(app).get('/api/chat/conversations')).status).toBe(401);
  });

  it('is the same conversation whichever side opens it', async () => {
    const id = await open(ana, { userId: bruno.id });
    expect(await open(bruno, { userId: ana.id })).toBe(id);
    expect((await get(ana, `/conversations/${id}`)).body.title).toBe('Bruno');
    expect((await get(bruno, `/conversations/${id}`)).body.title).toBe('Ana');
  });

  it('is private to the two people, even from administrators', async () => {
    const id = await open(ana, { userId: bruno.id });
    const message = await say(ana, id, 'particular');
    for (const outsider of [carla, admin]) {
      expect((await get(outsider, '/conversations')).body.items.some((c) => c.id === id)).toBe(false);
      expect((await get(outsider, `/conversations/${id}`)).status).toBe(404);
      expect((await get(outsider, `/conversations/${id}/messages`)).status).toBe(404);
      expect((await post(outsider, `/conversations/${id}/messages`, { body: 'oi' })).status).toBe(404);
      expect((await post(outsider, `/conversations/${id}/read`, { messageId: message.id })).status).toBe(404);
      expect((await del(outsider, `/conversations/${id}/messages/${message.id}`)).status).toBe(404);
    }
    const audit = await db.get("SELECT COUNT(*) AS n FROM audit_log WHERE new_value LIKE '%particular%'");
    expect(audit.n).toBe(0);
  });

  it('counts unread messages until they are read; own messages never count', async () => {
    const id = await open(ana, { userId: carla.id });
    await say(ana, id, 'um');
    const last = await say(ana, id, 'dois');
    expect(await unreadOf(carla, id)).toBe(2);
    expect(await unreadOf(ana, id)).toBe(0);
    expect((await post(carla, `/conversations/${id}/read`, { messageId: last.id })).status).toBe(200);
    expect(await unreadOf(carla, id)).toBe(0);
  });

  it('rejects empty, too long and self conversations with a message in Portuguese', async () => {
    const id = await open(ana, { userId: carla.id });
    const empty = await post(ana, `/conversations/${id}/messages`, { body: '   ' });
    expect(empty.status).toBe(400);
    expect(empty.body.message).toContain('Escreva uma mensagem.');
    expect((await post(ana, `/conversations/${id}/messages`, { body: 'x'.repeat(4001) })).status).toBe(400);
    expect((await post(ana, '/conversations', { userId: ana.id })).status).toBe(404);
    expect((await post(ana, '/conversations', {})).status).toBe(400);
    expect((await post(ana, '/conversations', { userId: carla.id, projectId: project })).status).toBe(400);
  });

  it('keeps the history but blocks sending to someone deactivated', async () => {
    const dora = await createLoggedUser('Dora', 'VIEWER');
    const id = await open(ana, { userId: dora.id });
    await say(ana, id, 'antes');
    await db.run('UPDATE users SET active = 0 WHERE id = ?', dora.id);
    expect((await get(ana, `/conversations/${id}/messages`)).body.items).toHaveLength(1);
    expect((await get(ana, `/conversations/${id}`)).body.canSend).toBe(false);
    expect((await post(ana, `/conversations/${id}/messages`, { body: 'depois' })).status).toBe(409);
    expect((await get(ana, '/contacts')).body.users.some((u) => u.id === dora.id)).toBe(false);
  });
});

describe('Messages', () => {
  it('lets only the author delete, erasing the text', async () => {
    const id = await open(ana, { userId: bruno.id });
    const message = await say(ana, id, 'segredo');
    expect((await del(bruno, `/conversations/${id}/messages/${message.id}`)).status).toBe(403);
    expect((await del(ana, `/conversations/${id}/messages/${message.id}`)).status).toBe(200);
    const shown = (await get(bruno, `/conversations/${id}/messages`)).body.items.find((m) => m.id === message.id);
    expect(shown).toMatchObject({ deleted: true, body: '' });
    expect((await db.get('SELECT body FROM chat_messages WHERE id = ?', message.id)).body).toBe('');
  });

  it('pages back through a long history without gaps', async () => {
    const id = await open(bruno, { userId: carla.id });
    for (let i = 1; i <= 60; i += 1) {
      await db.run('INSERT INTO chat_messages (conversation_id, author_id, body) VALUES (?, ?, ?)', id, bruno.id, String(i));
    }
    const latest = (await get(carla, `/conversations/${id}/messages`)).body;
    expect(latest.hasMore).toBe(true);
    const older = (await get(carla, `/conversations/${id}/messages?before=${latest.items[0].id}`)).body;
    expect(older.hasMore).toBe(false);
    expect([...older.items, ...latest.items].map((m) => m.body)).toEqual(Array.from({ length: 60 }, (_, i) => String(i + 1)));
  });
});

describe('Project conversations', () => {
  it('are shared by whoever sees the project, including read-only roles', async () => {
    const id = await open(ana, { projectId: project });
    await say(ana, id, 'oi projeto');
    expect((await post(bruno, `/conversations/${id}/messages`, { body: 'oi Ana' })).status).toBe(201);
    expect((await get(admin, `/conversations/${id}/messages`)).body.items).toHaveLength(2);
    expect((await get(carla, `/conversations/${id}/messages`)).status).toBe(404);
    const people = (await get(ana, `/conversations/${id}`)).body.participants.map((p) => p.name);
    expect(people).toEqual(expect.arrayContaining(['Ana', 'Bruno', 'Administrador do Sistema']));
    expect(people).not.toContain('Carla');
  });

  it('cannot be opened without access to the project', async () => {
    expect((await post(ana, '/conversations', { projectId: otherProject })).status).toBe(403);
    expect((await get(ana, '/contacts')).body.projects.map((p) => p.id)).toEqual([project]);
  });

  it('close to someone who loses access to the project', async () => {
    const id = await open(ana, { projectId: project });
    await scopeUserToProject(db, carla.id, project);
    expect((await get(carla, `/conversations/${id}`)).status).toBe(200);
    await db.run('DELETE FROM user_project_scope WHERE user_id = ? AND project_id = ?', carla.id, project);
    expect((await get(carla, `/conversations/${id}`)).status).toBe(404);
  });
});

describe('Team conversations', () => {
  it('follow the current members of the team', async () => {
    const id = await open(ana, { teamId: team });
    await say(ana, id, 'oi equipe');
    expect((await post(carla, '/conversations', { teamId: team })).status).toBe(403);
    // Administrators only take part in the teams they belong to.
    expect((await get(admin, `/conversations/${id}`)).status).toBe(404);

    const personId = await addToTeam(team, carla);
    expect(await unreadOf(carla, id)).toBe(1);
    expect((await get(carla, `/conversations/${id}`)).body.participants.map((p) => p.name)).toEqual(['Ana', 'Carla']);

    await db.run('UPDATE people SET active = 0 WHERE id = ?', personId);
    expect((await get(carla, `/conversations/${id}/messages`)).status).toBe(404);
  });

  it('disappear while the team is inactive', async () => {
    const id = await open(ana, { teamId: team });
    await db.run('UPDATE teams SET active = 0 WHERE id = ?', team);
    expect((await get(ana, `/conversations/${id}`)).status).toBe(404);
    expect((await get(ana, '/contacts')).body.teams).toEqual([]);
    await db.run('UPDATE teams SET active = 1 WHERE id = ?', team);
  });
});

describe('Rate limit', () => {
  it('is counted per person, so a busy chat does not lock the rest of the system', async () => {
    const busy = await createLoggedUser('Eva', 'VIEWER');
    for (let i = 0; i < 300; i += 1) await get(busy, '/conversations');
    expect((await get(busy, '/conversations')).status).toBe(429);
    expect((await get(ana, '/conversations')).status).toBe(200);
    expect((await withAuth(request(app).get('/api/projects'), busy.cookie)).status).toBe(200);
  });
});

describe('Live notices', () => {
  it('reach the participants only, without the message text', async () => {
    server = app.listen(0);
    const url = `http://127.0.0.1:${server.address().port}/api/chat/events`;
    const listen = async (user) => {
      const res = await fetch(url, { headers: { Cookie: user.cookie.map((c) => c.split(';')[0]).join('; ') } });
      expect(res.headers.get('content-type')).toContain('text/event-stream');
      const received = { text: '' };
      (async () => {
        const decoder = new TextDecoder();
        try { for await (const chunk of res.body) received.text += decoder.decode(chunk); } catch { /* closed at the end */ }
      })();
      return received;
    };
    const [toBruno, toCarla] = [await listen(bruno), await listen(carla)];
    const id = await open(ana, { userId: bruno.id });
    await say(ana, id, 'texto reservado');
    await vi.waitFor(() => expect(toBruno.text).toContain(`"conversationId":${id}`));
    expect(toBruno.text).not.toContain('texto reservado');
    expect(toCarla.text).not.toContain('data:');
  });
});
