const request = require('supertest');
const { initTestDb, closeTestDb, getDb, getApp, login, withAuth, createUser } = require('./helpers');

let app, db, adminCookie, viewerCookie;

beforeAll(async () => {
  await initTestDb();
  db = getDb();
  app = getApp();
  ({ cookie: adminCookie } = await login(app, 'admin@projetos.local', 'Test@1234'));
  await createUser(db, { name: 'Leitor Listas', email: 'leitor.listas@projetos.local', roleKey: 'VIEWER' });
  ({ cookie: viewerCookie } = await login(app, 'leitor.listas@projetos.local', 'Test@1234'));
});

afterAll(async () => {
  await closeTestDb();
});

describe('Editable responsible list (/api/people)', () => {
  it('adds a responsible and rejects a duplicate name', async () => {
    const res = await withAuth(request(app).post('/api/people'), adminCookie).send({ name: 'Maria Lista' });
    expect(res.status).toBe(201);
    const dup = await withAuth(request(app).post('/api/people'), adminCookie).send({ name: 'maria lista' });
    expect(dup.status).toBe(409);
  });

  it('renames a responsible and keeps the name on their actions in step', async () => {
    const created = await withAuth(request(app).post('/api/people'), adminCookie).send({ name: 'João Antigo' });
    const personId = created.body.id;
    const project = await db.run("INSERT INTO projects (name) VALUES ('Projeto Listas') RETURNING id");
    const area = await db.run("INSERT INTO areas (name) VALUES ('Área Listas') RETURNING id");
    const action = await withAuth(request(app).post('/api/actions'), adminCookie).send({
      projectId: project.lastInsertRowid, areaId: area.lastInsertRowid, refMonth: '2026-10',
      description: 'Ação do João', responsibleName: 'João Antigo', status: 'ANDAMENTO',
    });
    expect(action.status).toBe(201);

    const patch = await withAuth(request(app).patch(`/api/people/${personId}`), adminCookie).send({ name: 'João Novo' });
    expect(patch.status).toBe(200);
    const row = await db.get('SELECT responsible_name, person_id FROM actions WHERE uuid = ?', action.body.uuid);
    expect(row.responsible_name).toBe('João Novo');
    expect(row.person_id).toBe(personId);
  });

  it('inactivates a responsible without deleting it', async () => {
    const created = await withAuth(request(app).post('/api/people'), adminCookie).send({ name: 'Pessoa Inativa' });
    const patch = await withAuth(request(app).patch(`/api/people/${created.body.id}`), adminCookie).send({ active: false });
    expect(patch.status).toBe(200);
    const list = await withAuth(request(app).get('/api/people'), adminCookie);
    expect(list.body.items.find((p) => p.id === created.body.id).active).toBe(0);
  });

  it('does not let a viewer edit the list', async () => {
    const res = await withAuth(request(app).post('/api/people'), viewerCookie).send({ name: 'Não Pode' });
    expect(res.status).toBe(403);
  });
});

describe('Team registry (Configurações > Equipe)', () => {
  const add = (body) => withAuth(request(app).post('/api/people'), adminCookie).send(body);
  const edit = (id, body) => withAuth(request(app).patch(`/api/people/${id}`), adminCookie).send(body);
  const team = async (cookie = adminCookie) => withAuth(request(app).get('/api/people/team'), cookie);
  const member = async (id) => (await team()).body.items.find((p) => p.id === id);

  it('stores cargo, área and contact, and a partial edit keeps the other fields', async () => {
    const areaId = (await db.run("INSERT INTO areas (name) VALUES ('Área Equipe') RETURNING id")).lastInsertRowid;
    const { status, body: { id } } = await add({ name: 'Ana Equipe', jobTitle: ' Analista ', email: 'ana@equipe.local', phone: '(11) 90000-0000', areaId });
    expect(status).toBe(201);
    expect(await member(id)).toMatchObject({ job_title: 'Analista', email: 'ana@equipe.local', phone: '(11) 90000-0000', area_name: 'Área Equipe' });

    expect((await edit(id, { active: false })).status).toBe(200);
    expect(await member(id)).toMatchObject({ active: 0, job_title: 'Analista', email: 'ana@equipe.local', area_id: areaId });

    expect((await edit(id, { phone: '', areaId: null, jobTitle: 'Coordenadora' })).status).toBe(200);
    expect(await member(id)).toMatchObject({ phone: null, area_id: null, job_title: 'Coordenadora' });
    const audit = await db.all("SELECT field_name, old_value, new_value FROM audit_log WHERE entity_type = 'PERSON' AND entity_id = ?", String(id));
    expect(audit).toContainEqual({ field_name: 'area_name', old_value: 'Área Equipe', new_value: null });
  });

  it('rejects an invalid or repeated e-mail, an unknown área and a missing name', async () => {
    const invalid = await add({ name: 'E-mail Ruim', email: 'sem-arroba' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.message).toContain('Informe um e-mail válido.');
    const first = await add({ name: 'Dono do E-mail', email: 'dono@equipe.local' });
    expect((await add({ name: 'Outro Dono', email: 'DONO@equipe.local' })).status).toBe(409);
    expect((await edit(first.body.id, { email: 'dono@equipe.local' })).status).toBe(200);
    expect((await add({ name: 'Área Inexistente', areaId: 999999 })).status).toBe(400);
    expect((await add({ jobTitle: 'Sem nome' })).body.message).toContain('Informe o nome do responsável.');
  });

  it('shows contact details only to who manages the team', async () => {
    expect((await team(viewerCookie)).status).toBe(403);
    const list = await withAuth(request(app).get('/api/people'), viewerCookie);
    expect(Object.keys(list.body.items[0]).sort()).toEqual(['active', 'id', 'name']);
  });
});

describe('Editable área/processo list (/api/areas)', () => {
  it('adds, renames and inactivates an área/processo', async () => {
    const created = await withAuth(request(app).post('/api/areas'), adminCookie).send({ name: 'Processo Novo' });
    expect(created.status).toBe(201);
    const renamed = await withAuth(request(app).patch(`/api/areas/${created.body.id}`), adminCookie).send({ name: 'Processo Renomeado', active: false });
    expect(renamed.status).toBe(200);
    const row = await db.get('SELECT name, active FROM areas WHERE id = ?', created.body.id);
    expect(row).toEqual({ name: 'Processo Renomeado', active: 0 });
  });
});
