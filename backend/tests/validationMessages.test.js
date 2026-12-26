const request = require('supertest');
const { initTestDb, closeTestDb, getDb, getApp, login, withAuth, createProject, createArea, createAction } = require('./helpers');

let app, db, cookie, projectId, areaId, adminId;

beforeAll(async () => {
  await initTestDb();
  db = getDb();
  app = getApp();
  projectId = await createProject(db, 'Projeto Validação');
  areaId = await createArea(db, 'Área Validação');
  ({ cookie, user: { id: adminId } } = await login(app, 'admin@projetos.local'));
});

afterAll(async () => { await closeTestDb(); });

const send = (method, url, body) => withAuth(request(app)[method](url), cookie).send(body);

describe('Mensagens de validação em português', () => {
  it('asks for the reference month when it is missing', async () => {
    const res = await send('post', '/api/actions', { projectId, areaId, description: 'Ação sem mês', status: 'ANDAMENTO', unassigned: true });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Dados inválidos: Informe o mês de referência.');
  });

  it('explains an invalid project priority', async () => {
    for (const priority of ['alta', 0, 1.5, 1000]) {
      const res = await send('post', '/api/projects', { name: 'Projeto Prioridade', managerUserId: adminId, priority });
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(/^Dados inválidos: A prioridade deve ser um número inteiro de 1 a 999/);
    }
  });

  it('explains invalid actual hours', async () => {
    const { businessId } = await createAction(db, { projectId, areaId });
    const url = `/api/actions/${businessId}/actual-hours`;
    expect((await send('put', url, { actualHours: 'dez' })).body.message).toBe('Dados inválidos: Informe as horas reais.');
    expect((await send('put', url, { actualHours: -1 })).body.message).toBe('Dados inválidos: As horas reais não podem ser negativas.');
  });

  it("never shows zod's built-in English messages", async () => {
    const bodies = [{}, { name: 1 }, { name: 'A', email: 'x', role: 'ADMIN' }, { name: 'Nome', email: 'a@b.com', role: 'ADMIN', password: '123', projectScope: 'x' }];
    for (const body of bodies) {
      const res = await send('post', '/api/users', body);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Dados inválidos.');
      expect(res.body.details.length).toBeGreaterThan(0);
    }
    const badStatus = await send('post', '/api/actions', { projectId, areaId, refMonth: '2026-01', description: 'Ação', status: 'OUTRO', unassigned: true });
    expect(badStatus.status).toBe(400);
    expect(badStatus.body.message).toBe('Dados inválidos.');
  });
});

describe('Visões salvas', () => {
  it('saves and returns filters of any shape', async () => {
    const filters = { status: ['ANDAMENTO'], q: 'texto', page: 2, projectId: null };
    const saved = await send('post', '/api/saved-views', { name: 'Minha visão', filters, columns: ['status'] });
    expect(saved.status).toBe(201);
    const list = await withAuth(request(app).get('/api/saved-views'), cookie);
    expect(list.body.items[0]).toMatchObject({ name: 'Minha visão', filters, columns: ['status'] });
  });
});
