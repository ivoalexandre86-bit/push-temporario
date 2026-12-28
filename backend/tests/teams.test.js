const request = require('supertest');
const { initTestDb, closeTestDb, getDb, getApp, login, withAuth, createUser } = require('./helpers');

let app, db, admin, manager, contributor, contributorId;

beforeAll(async () => {
  await initTestDb();
  db = getDb();
  app = getApp();
  admin = (await login(app, 'admin@projetos.local')).cookie;
  await createUser(db, { name: 'Gerente Equipes', email: 'gerente.equipes@test.local', roleKey: 'PROJECT_MANAGER' });
  contributorId = await createUser(db, { name: 'Colab Equipes', email: 'colab.equipes@test.local', roleKey: 'CONTRIBUTOR' });
  manager = (await login(app, 'gerente.equipes@test.local')).cookie;
  contributor = (await login(app, 'colab.equipes@test.local')).cookie;
});

afterAll(async () => { await closeTestDb(); });

const send = (method, url, cookie, body) => withAuth(request(app)[method](`/api${url}`), cookie).send(body);
const person = async (name) => (await send('post', '/people', admin, { name })).body.id;
const team = async (id) => (await send('get', '/teams', admin)).body.items.find((t) => t.id === id);

describe('Teams', () => {
  it('a manager creates a team, changes its members and inactivates it', async () => {
    const [ana, bia] = [await person('Ana Time'), await person('Bia Time')];
    const created = await send('post', '/teams', manager, { name: 'Expedição', memberIds: [bia, ana, ana] });
    expect(created.status).toBe(201);
    const { id } = created.body;
    expect((await team(id)).members.map((m) => m.name)).toEqual(['Ana Time', 'Bia Time']);

    expect((await send('patch', `/teams/${id}`, manager, { active: false })).status).toBe(200);
    expect(await team(id)).toMatchObject({ active: 0, members: [{ id: ana }, { id: bia }] });

    expect((await send('patch', `/teams/${id}`, manager, { memberIds: [bia] })).status).toBe(200);
    expect((await team(id)).members.map((m) => m.id)).toEqual([bia]);
    const audit = await db.get("SELECT old_value, new_value FROM audit_log WHERE entity_type = 'TEAM' AND field_name = 'teamMembers'");
    expect(audit).toEqual({ old_value: 'Ana Time, Bia Time', new_value: 'Bia Time' });
  });

  it('rejects a repeated name, an unknown person and roles that do not manage lists', async () => {
    await send('post', '/teams', admin, { name: 'Única' });
    expect((await send('post', '/teams', admin, { name: 'única' })).status).toBe(409);
    expect((await send('post', '/teams', admin, { name: 'Com fantasma', memberIds: [999999] })).status).toBe(400);
    expect((await send('get', '/teams', contributor)).status).toBe(403);
    expect((await send('post', '/teams', contributor, { name: 'Não pode' })).status).toBe(403);
  });
});

describe('Linking a person to a login', () => {
  it('only the administrator does it, one person per user', async () => {
    const id = await person('Colab Pessoa');
    expect((await send('patch', `/people/${id}`, manager, { userId: contributorId })).status).toBe(403);
    expect((await send('patch', `/people/${id}`, admin, { userId: contributorId })).status).toBe(200);
    expect((await send('patch', `/people/${id}`, manager, { jobTitle: 'Analista', userId: contributorId })).status).toBe(200);
    expect((await send('patch', `/people/${id}`, manager, { userId: null })).status).toBe(403);
    expect((await db.get('SELECT user_id FROM people WHERE id = ?', id)).user_id).toBe(contributorId);

    const other = await person('Outra Pessoa');
    expect((await send('patch', `/people/${other}`, admin, { userId: contributorId })).status).toBe(409);
    expect((await send('patch', `/people/${other}`, admin, { userId: 999999 })).status).toBe(400);
  });
});
