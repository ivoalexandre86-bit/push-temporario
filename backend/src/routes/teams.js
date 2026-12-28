const express = require('express');
const { z } = require('zod');
const db = require('../db/connection');
const { authenticate } = require('../middleware/auth');
const { requirePermission } = require('../middleware/rbac');
const { PERMISSIONS } = require('../permissions');
const auditService = require('../services/auditService');
const { AppError } = require('../middleware/errorHandler');

// Teams (Configurações > Equipe): named groups of people from the responsáveis
// catalog, managed by the same roles that manage that catalog.
const router = express.Router();
router.use(authenticate);
router.use(requirePermission(PERMISSIONS.AREAS_MANAGE));

const membersOf = (teamId) => db.all(`
  SELECT pe.id, pe.name, pe.active FROM team_members tm JOIN people pe ON pe.id = tm.person_id
  WHERE tm.team_id = ? ORDER BY lower(pe.name)
`, teamId);

router.get('/', async (req, res, next) => {
  try {
    const teams = await db.all('SELECT id, name, active FROM teams ORDER BY lower(name)');
    for (const t of teams) t.members = await membersOf(t.id);
    res.json({ items: teams });
  } catch (err) { next(err); }
});

const upsertSchema = z.object({
  name: z.string({ error: 'Informe o nome da equipe.' }).trim().min(1, 'Informe o nome da equipe.').max(120, 'Nome: use no máximo 120 caracteres.'),
  active: z.boolean().optional(),
  memberIds: z.array(z.number().int()).transform((ids) => [...new Set(ids)]).optional(),
});

async function assertValidTeam(body, id = 0) {
  if (body.name !== undefined && await db.get('SELECT id FROM teams WHERE lower(name) = lower(?) AND id <> ?', body.name, id)) {
    throw new AppError(409, 'DUPLICATE', 'Já existe uma equipe com este nome.');
  }
  if (body.memberIds?.length) {
    const found = await db.all(`SELECT id FROM people WHERE id IN (${body.memberIds.map(() => '?').join(',')})`, ...body.memberIds);
    if (found.length !== body.memberIds.length) throw new AppError(400, 'VALIDATION_ERROR', 'Pessoa não encontrada.');
  }
}

async function saveMembers(tx, teamId, memberIds) {
  await tx.run('DELETE FROM team_members WHERE team_id = ?', teamId);
  for (const personId of memberIds) await tx.run('INSERT INTO team_members (team_id, person_id) VALUES (?, ?)', teamId, personId);
}

const memberNames = (members) => members.map((m) => m.name).join(', ');

router.post('/', async (req, res, next) => {
  try {
    const body = upsertSchema.parse(req.body);
    await assertValidTeam(body);
    const id = await db.transaction(async (tx) => {
      const info = await tx.run('INSERT INTO teams (name, active) VALUES (?, ?) RETURNING id', body.name, body.active === false ? 0 : 1);
      await saveMembers(tx, info.lastInsertRowid, body.memberIds || []);
      return info.lastInsertRowid;
    });
    await auditService.record({
      entityType: 'TEAM', entityId: id, actionType: 'CREATE',
      newValue: { name: body.name, teamMembers: memberNames(await membersOf(id)) }, actor: req.user, req,
    });
    res.status(201).json({ id });
  } catch (err) { next(err); }
});

router.patch('/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const before = await db.get('SELECT id, name, active FROM teams WHERE id = ?', id);
    if (!before) throw new AppError(404, 'NOT_FOUND', 'Equipe não encontrada.');
    const body = upsertSchema.partial().parse(req.body);
    await assertValidTeam(body, id);
    before.teamMembers = memberNames(await membersOf(id));
    const name = body.name !== undefined ? body.name : before.name;
    const active = body.active !== undefined ? (body.active ? 1 : 0) : before.active;
    await db.transaction(async (tx) => {
      await tx.run('UPDATE teams SET name = ?, active = ? WHERE id = ?', name, active, id);
      if (body.memberIds) await saveMembers(tx, id, body.memberIds);
    });
    await auditService.recordDiff({
      entityType: 'TEAM', entityId: id, before, after: { name, active, teamMembers: memberNames(await membersOf(id)) },
      fieldsToTrack: ['name', 'active', 'teamMembers'], actor: req.user, req,
    });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

module.exports = router;
