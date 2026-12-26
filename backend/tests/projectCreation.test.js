const fs = require('fs');
const path = require('path');
const request = require('supertest');
const { initTestDb, closeTestDb, getDb, getApp, login, withAuth, createUser, createArea, createProject, createAction, scopeUserToProject } = require('./helpers');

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

  describe('adding actions', () => {
    let areaId;
    beforeAll(async () => { areaId = await createArea(db, 'Área Criação'); });
    const addAction = (role, projectId) => withAuth(request(app).post('/api/actions'), users[role].cookie)
      .send({ projectId, areaId, refMonth: '2026-01', description: 'Ação nova', status: 'ANDAMENTO', unassigned: true });

    it('CONTRIBUTOR adds actions to a project they created, even when someone else manages it', async () => {
      const own = await post(users.CONTRIBUTOR.cookie, { name: 'Ações próprias', managerUserId: adminId });
      expect((await addAction('CONTRIBUTOR', own.body.id)).status).toBe(201);
    });

    it('CONTRIBUTOR cannot add actions to a project they can see but did not create', async () => {
      const other = await createProject(db, 'Projeto compartilhado');
      await scopeUserToProject(db, users.CONTRIBUTOR.id, other);
      expect((await addAction('CONTRIBUTOR', other)).status).toBe(403);
    });

    it('CONTRIBUTOR edits actions and logs hours (pending approval) in a project they created', async () => {
      const own = await post(users.CONTRIBUTOR.cookie, { name: 'Edição própria', managerUserId: adminId });
      const action = (await addAction('CONTRIBUTOR', own.body.id)).body;
      const edited = await withAuth(request(app).patch(`/api/actions/${action.id}`), users.CONTRIBUTOR.cookie)
        .send({ status: 'CONCLUÍDO', completionDate: '2026-01-31' });
      expect(edited.status).toBe(200);
      expect(edited.body.project.createdByUserId).toBe(users.CONTRIBUTOR.id);
      const hours = await withAuth(request(app).post('/api/time-entries'), users.CONTRIBUTOR.cookie)
        .send({ actionId: action.id, entryDate: '2026-01-10', hours: 2, type: 'ACTUAL' });
      expect(hours.status).toBe(201);
      expect(hours.body.approvalStatus).toBe('PENDING');
      const entry = await withAuth(request(app).patch(`/api/time-entries/${hours.body.id}`), users.CONTRIBUTOR.cookie).send({ hours: 3 });
      expect(entry.status).toBe(200);
    });

    it('CONTRIBUTOR cannot edit, log hours or move actions into a project they did not create', async () => {
      const other = await createProject(db, 'Compartilhado para edição');
      await scopeUserToProject(db, users.CONTRIBUTOR.id, other);
      const foreign = await createAction(db, { projectId: other, areaId });
      const patch = (id, body) => withAuth(request(app).patch(`/api/actions/${id}`), users.CONTRIBUTOR.cookie).send(body);
      expect((await patch(foreign.businessId, { observations: 'x' })).status).toBe(403);
      const hours = await withAuth(request(app).post('/api/time-entries'), users.CONTRIBUTOR.cookie)
        .send({ actionId: foreign.businessId, entryDate: '2026-01-10', hours: 2, type: 'ACTUAL' });
      expect(hours.status).toBe(403);

      const own = await post(users.CONTRIBUTOR.cookie, { name: 'Origem da mudança', managerUserId: adminId });
      const action = (await addAction('CONTRIBUTOR', own.body.id)).body;
      expect((await patch(action.id, { projectId: other })).status).toBe(403);
    });

    it.each(['VIEWER', 'AUDITOR'])('%s cannot add actions, even to a project they created under another role', async (role) => {
      const project = await createProject(db, `Antigo de ${role}`);
      await db.run('UPDATE projects SET created_by_user_id = ? WHERE id = ?', users[role].id, project);
      expect((await addAction(role, project)).status).toBe(403);
      const action = await createAction(db, { projectId: project, areaId });
      expect((await withAuth(request(app).patch(`/api/actions/${action.businessId}`), users[role].cookie).send({ observations: 'x' })).status).toBe(403);
    });
  });

  it('migration 0010 grants the permission on an existing database', async () => {
    await db.run("DELETE FROM permissions WHERE key = 'projects.create'");
    await db.exec(fs.readFileSync(path.join(__dirname, '../src/db/migrations/0010_projects_create_permission.sql'), 'utf8'));
    const rows = await db.all(`SELECT r.key FROM role_permissions rp JOIN roles r ON r.id = rp.role_id
      JOIN permissions p ON p.id = rp.permission_id WHERE p.key = 'projects.create' ORDER BY r.key`);
    expect(rows.map((r) => r.key)).toEqual(['ADMIN', 'CONTRIBUTOR', 'PROJECT_MANAGER']);
  });
});
