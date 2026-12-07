const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { initTestDb, closeTestDb, getDb, getApp, login, withAuth, createUser } = require('./helpers');

// Every role except the read-only ones (Visualizador, Auditor) can create projects and manage their own.
let app, db, adminId;
const users = {};

beforeAll(async () => {
  await initTestDb();
  db = getDb();
  app = getApp();
  adminId = (await db.get("SELECT id FROM users WHERE email = 'admin@projetos.local'")).id;
  for (const roleKey of ['PROJECT_MANAGER', 'CONTRIBUTOR', 'AUDITOR', 'VIEWER']) {
    const email = `cria.${roleKey.toLowerCase()}@test.local`;
    const id = await createUser(db, { name: `Cria ${roleKey}`, email, roleKey });
    const { cookie } = await login(app, email);
    users[roleKey] = { id, cookie };
  }
});

afterAll(async () => {
  await closeTestDb();
});

const post = (cookie, body) => withAuth(request(app).post('/api/projects'), cookie).send(body);

describe('Project creation by role', () => {
  it.each(['PROJECT_MANAGER', 'CONTRIBUTOR'])('%s creates a project, manages it and sees it', async (role) => {
    const { id, cookie } = users[role];
    const me = await withAuth(request(app).get('/api/me'), cookie);
    expect(me.body.permissions).toContain('projects.create');
    const options = await withAuth(request(app).get('/api/projects/manager-options'), cookie);
    expect(options.body.items.map((u) => u.id)).toEqual(expect.arrayContaining([id, adminId]));

    const res = await post(cookie, { name: `Projeto de ${role}`, managerUserId: id });
    expect(res.status).toBe(201);
    const row = await db.get('SELECT manager_user_id, created_by_user_id FROM projects WHERE id = ?', res.body.id);
    expect(row).toMatchObject({ manager_user_id: id, created_by_user_id: id });
    const list = await withAuth(request(app).get('/api/projects'), cookie);
    expect(list.body.items.map((p) => p.id)).toContain(res.body.id);
  });

  it('keeps the project visible to its creator when someone else manages it, and hidden from others', async () => {
    const res = await post(users.CONTRIBUTOR.cookie, { name: 'Gerido pelo admin', managerUserId: adminId });
    expect(res.status).toBe(201);
    expect((await withAuth(request(app).get(`/api/projects/${res.body.id}`), users.CONTRIBUTOR.cookie)).status).toBe(200);
    expect((await withAuth(request(app).get(`/api/projects/${res.body.id}`), users.PROJECT_MANAGER.cookie)).status).toBe(403);
  });

  it('does not let a creator appoint another user without a manager role', async () => {
    const res = await post(users.CONTRIBUTOR.cookie, { name: 'Gerente alheio', managerUserId: users.VIEWER.id });
    expect(res.status).toBe(400);
  });

  it.each(['VIEWER', 'AUDITOR'])('forbids %s', async (role) => {
    const { id, cookie } = users[role];
    const me = await withAuth(request(app).get('/api/me'), cookie);
    expect(me.body.permissions).not.toContain('projects.create');
    expect((await post(cookie, { name: `Projeto de ${role}`, managerUserId: id })).status).toBe(403);
    expect((await withAuth(request(app).get('/api/projects/manager-options'), cookie)).status).toBe(403);
  });

  it('migration 0010 grants the permission on an existing database', async () => {
    await db.run("DELETE FROM permissions WHERE key = 'projects.create'");
    await db.exec(fs.readFileSync(path.join(__dirname, '../src/db/migrations/0010_projects_create_permission.sql'), 'utf8'));
    const rows = await db.all(`SELECT r.key FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
      JOIN permissions p ON p.id = rp.permission_id WHERE p.key = 'projects.create' ORDER BY r.key`);
    expect(rows.map((r) => r.key)).toEqual(['ADMIN', 'CONTRIBUTOR', 'PROJECT_MANAGER']);
  });
});
