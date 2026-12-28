const express = require('express');
const { z } = require('zod');
const db = require('../db/connection');
const { authenticate } = require('../middleware/auth');
const { requirePermission, roleHasPermission } = require('../middleware/rbac');
const { PERMISSIONS } = require('../permissions');
const auditService = require('../services/auditService');
const { AppError } = require('../middleware/errorHandler');

const router = express.Router();
router.use(authenticate);

// Distinct list of responsible-person names (imported "QUEM" catalog + any
// added since). Used to populate filter/assignee dropdowns.
router.get('/', async (req, res, next) => {
  try {
    const rows = await db.all('SELECT id, name, active FROM people ORDER BY name');
    res.json({ items: rows });
  } catch (err) { next(err); }
});

const MEMBER_SELECT = `
  SELECT pe.id, pe.name, pe.active, pe.job_title, pe.email, pe.phone, pe.area_id, ar.name AS area_name,
         pe.user_id, u.name AS user_name
  FROM people pe LEFT JOIN areas ar ON ar.id = pe.area_id LEFT JOIN users u ON u.id = pe.user_id
`;

// The same people with their team data (Configurações > Equipe). Contact
// details stay out of GET / because every signed-in user can read that one.
router.get('/team', requirePermission(PERMISSIONS.AREAS_MANAGE), async (req, res, next) => {
  try {
    res.json({ items: await db.all(`${MEMBER_SELECT} ORDER BY lower(pe.name)`) });
  } catch (err) { next(err); }
});

/** Optional text: '' clears it (null); a missing field stays undefined, so PATCH leaves it alone. */
const optionalText = (max, label) => z.string().trim().max(max, `${label}: use no máximo ${max} caracteres.`)
  .nullish().transform((v) => (v === undefined ? undefined : v || null));

// The responsible list is edited by the same roles that manage the
// área/processo list (admins and project managers).
const upsertSchema = z.object({
  name: z.string({ error: 'Informe o nome do responsável.' }).trim().min(1, 'Informe o nome do responsável.'),
  active: z.boolean().optional(),
  jobTitle: optionalText(120, 'Cargo'),
  email: optionalText(200, 'E-mail').refine((v) => !v || z.email().safeParse(v).success, 'Informe um e-mail válido.'),
  phone: optionalText(30, 'Telefone'),
  areaId: z.number().int().nullish(),
  userId: z.number().int().nullish(), // the person's login
});

/**
 * Rejects a name, e-mail or login already used by someone else, and an unknown
 * área/processo. `current` is the stored person when editing: values that did
 * not change are not checked again. Only who manages users (Administrador) sets or changes the login.
 */
async function assertValidMember(body, actor, current) {
  const id = current?.id || 0;
  const renamed = body.name !== undefined && body.name.toLowerCase() !== current?.name.toLowerCase();
  if (renamed && await db.get('SELECT id FROM people WHERE lower(name) = lower(?) AND id <> ?', body.name, id)) {
    throw new AppError(409, 'DUPLICATE', 'Já existe um responsável com este nome.');
  }
  if (body.email) {
    const clash = await db.get('SELECT name FROM people WHERE lower(email) = lower(?) AND id <> ?', body.email, id);
    if (clash) throw new AppError(409, 'DUPLICATE', `Este e-mail já está no cadastro de ${clash.name}.`);
  }
  if (body.areaId && !(await db.get('SELECT id FROM areas WHERE id = ?', body.areaId))) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Área/processo não encontrado.');
  }
  if (body.userId !== undefined && body.userId !== (current?.user_id ?? null)) {
    if (!(await roleHasPermission(actor.role_key, PERMISSIONS.USERS_MANAGE))) {
      throw new AppError(403, 'FORBIDDEN', 'Só o Administrador pode ligar uma pessoa a um usuário do sistema.');
    }
    if (body.userId && !(await db.get('SELECT id FROM users WHERE id = ?', body.userId))) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Usuário não encontrado.');
    }
    const linked = body.userId && await db.get('SELECT name FROM people WHERE user_id = ? AND id <> ?', body.userId, id);
    if (linked) throw new AppError(409, 'DUPLICATE', `Este usuário já está ligado a ${linked.name}.`);
  }
}

router.post('/', requirePermission(PERMISSIONS.AREAS_MANAGE), async (req, res, next) => {
  try {
    const body = upsertSchema.parse(req.body);
    await assertValidMember(body, req.user);
    const info = await db.run(
      'INSERT INTO people (name, active, job_title, email, phone, area_id, user_id) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id',
      body.name, body.active === false ? 0 : 1, body.jobTitle ?? null, body.email ?? null, body.phone ?? null, body.areaId ?? null, body.userId ?? null
    );
    await auditService.record({ entityType: 'PERSON', entityId: info.lastInsertRowid, actionType: 'CREATE', newValue: body.name, actor: req.user, req });
    res.status(201).json({ id: info.lastInsertRowid });
  } catch (err) { next(err); }
});

router.patch('/:id', requirePermission(PERMISSIONS.AREAS_MANAGE), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const before = await db.get(`${MEMBER_SELECT} WHERE pe.id = ?`, id);
    if (!before) throw new AppError(404, 'NOT_FOUND', 'Responsável não encontrado.');
    const body = upsertSchema.partial().parse(req.body);
    await assertValidMember(body, req.user, before);
    const pick = (value, current) => (value !== undefined ? value : current);
    const name = pick(body.name, before.name);
    const active = body.active !== undefined ? (body.active ? 1 : 0) : before.active;
    await db.run('UPDATE people SET name = ?, active = ?, job_title = ?, email = ?, phone = ?, area_id = ?, user_id = ? WHERE id = ?',
      name, active, pick(body.jobTitle, before.job_title), pick(body.email, before.email),
      pick(body.phone, before.phone), pick(body.areaId, before.area_id), pick(body.userId, before.user_id), id);
    // Actions keep the responsible's name as text too; keep it in step with a rename.
    if (name !== before.name) {
      await db.run('UPDATE actions SET responsible_name = ? WHERE person_id = ?', name, id);
    }
    await auditService.recordDiff({
      entityType: 'PERSON', entityId: id, before, after: await db.get(`${MEMBER_SELECT} WHERE pe.id = ?`, id),
      fieldsToTrack: ['name', 'active', 'job_title', 'email', 'phone', 'area_name', 'user_name'], actor: req.user, req,
    });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

module.exports = router;
