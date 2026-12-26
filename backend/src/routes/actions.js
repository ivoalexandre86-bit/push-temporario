const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const { z } = require('zod');
const { v4: uuidv4 } = require('uuid');
const db = require('../db/connection');
const { authenticate } = require('../middleware/auth');
const { requirePermission, canAccessProject, canCreateActionIn, canEditAction, allowedAreaIds } = require('../middleware/rbac');
const { PERMISSIONS } = require('../permissions');
const { buildActionFilters, BASE_FROM } = require('../services/actionFilters');
const { shapeAction, SINGLE_ACTION_SELECT, nextBusinessId } = require('../services/actionsService');
const auditService = require('../services/auditService');
const aiService = require('../services/aiService');
const { toCSV, toXLSXBuffer, dateFmt, numFmt } = require('../services/exportService');
const { AppError } = require('../middleware/errorHandler');
const { nowISO, isValidRefMonth, validateActionDates } = require('../utils/dates');

const router = express.Router();
router.use(authenticate);
router.use(requirePermission(PERMISSIONS.ACTIONS_VIEW));

const VALID_STATUSES = ['ANDAMENTO', 'CANCELADO', 'CONCLUÍDO', 'EM ESTUDO'];
const VALID_SORT = new Set(['business_id', 'ref_month', 'start_date', 'due_date', 'completion_date', 'status', 'updated_at', 'project_name', 'area_name']);
// Same pt-BR message as validateActionDates (utils/dates), naming the field.
const dateField = (label) => {
  const message = `${label} inválida: use uma data real no formato dd/mm/aaaa.`;
  return z.string().regex(/^\d{4}-\d{2}-\d{2}$/, message).refine((value) => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, message);
};

function checkActionDateOrder(values, changedFields = null) {
  const { startDate, dueDate, completionDate } = values;
  const startChanged = !changedFields || changedFields.has('startDate');
  const dueChanged = !changedFields || changedFields.has('dueDate');
  const completionChanged = !changedFields || changedFields.has('completionDate');
  if ((startChanged || dueChanged) && startDate && dueDate && dueDate < startDate) {
    throw new AppError(400, 'VALIDATION_ERROR', 'O prazo não pode ser anterior à data de início.');
  }
  if ((startChanged || completionChanged) && startDate && completionDate && completionDate < startDate) {
    throw new AppError(400, 'VALIDATION_ERROR', 'A data de conclusão não pode ser anterior à data de início.');
  }
}

const REF_MONTH_MESSAGE = 'Mês de referência inválido: use o formato mm/aaaa.';

/** Normalizes a validated YYYY-MM / YYYY-MM-DD value to YYYY-MM-01. */
function normalizeRefMonth(value) {
  return `${value.slice(0, 7)}-01`;
}

/** Throws a 400 with every date issue (pt-BR) so nothing invalid is saved. */
function assertValidActionDates(dates) {
  const issues = validateActionDates(dates);
  if (issues.length) {
    throw new AppError(400, 'VALIDATION_ERROR', issues.map((i) => i.message).join(' '), issues);
  }
}

async function getUserByNameOrCreatePerson(name) {
  if (!name || !name.trim()) return null;
  const trimmed = name.trim();
  let person = await db.get('SELECT id FROM people WHERE lower(name) = lower(?)', trimmed);
  if (!person) {
    const info = await db.run('INSERT INTO people (name) VALUES (?) RETURNING id', trimmed);
    person = { id: info.lastInsertRowid };
  }
  return person.id;
}

// ------------------------------------------------------------------------
// LIST (paginated, sortable, filterable)
// ------------------------------------------------------------------------
router.get('/', async (req, res, next) => {
  try {
    const { where, params, filtersEcho } = await buildActionFilters(req.query, req.user);
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize) || 25));
    const sortBy = VALID_SORT.has(req.query.sortBy) ? req.query.sortBy : 'business_id';
    const sortDir = req.query.sortDir === 'desc' ? 'DESC' : 'ASC';

    const countRow = await db.get(`SELECT COUNT(*) AS total ${BASE_FROM} WHERE ${where}`, ...params);
    const total = countRow.total;

    // Status KPIs: every filter applies except the status one, so the other
    // statuses keep their counts after the user clicks a KPI.
    const kpiFilters = await buildActionFilters({ ...req.query, status: undefined }, req.user);
    const statusRows = await db.all(`SELECT a.status, COUNT(*) AS n ${BASE_FROM} WHERE ${kpiFilters.where} GROUP BY a.status`, ...kpiFilters.params);
    const statusCounts = Object.fromEntries(VALID_STATUSES.map((st) => [st, 0]));
    for (const r of statusRows) statusCounts[r.status] = Number(r.n);

    // Footer totals of the grid: every action that matches the filters, not
    // only the current page (same rules as the action_hours view).
    const totalsRow = await db.get(`
      SELECT COALESCE(SUM(ah.planned_hours_total), 0) AS planned, COALESCE(SUM(ah.actual_hours_total), 0) AS actual
      ${BASE_FROM} WHERE ${where}
    `, ...params);
    const roundHours = (n) => Math.round(Number(n) * 100) / 100;
    const hoursTotals = {
      planned: roundHours(totalsRow.planned),
      actual: roundHours(totalsRow.actual),
      variance: roundHours(Number(totalsRow.actual) - Number(totalsRow.planned)),
    };

    const sortCol = sortBy === 'project_name' ? 'p.name' : sortBy === 'area_name' ? 'ar.name' : `a.${sortBy}`;
    const rows = await db.all(`
      SELECT a.*, p.name AS project_name, p.created_by_user_id AS project_created_by, ar.name AS area_name, au.name AS assignee_name,
             ah.planned_hours_total, ah.actual_hours_total,
             (SELECT COUNT(*) FROM attachments att WHERE att.action_uuid = a.uuid) AS attachment_count
      ${BASE_FROM}
      WHERE ${where}
      ORDER BY ${sortCol} ${sortDir}, a.business_id ASC
      LIMIT ? OFFSET ?
    `, ...params, pageSize, (page - 1) * pageSize);

    res.json({
      items: rows.map(shapeAction),
      page, pageSize, total, totalPages: Math.ceil(total / pageSize),
      statusCounts,
      hoursTotals,
      filters: filtersEcho,
    });
  } catch (err) { next(err); }
});

// ------------------------------------------------------------------------
// EXPORT (CSV / XLSX) — respects the exact same filters as the list
// ------------------------------------------------------------------------
const EXPORT_COLUMNS = [
  { key: 'id', header: 'ID' },
  { key: 'projectName', header: 'Projeto' },
  { key: 'refMonth', header: 'Mês Ref.', format: dateFmt },
  { key: 'areaName', header: 'Área/Processo' },
  { key: 'description', header: 'Ação' },
  { key: 'responsibleName', header: 'Quem' },
  { key: 'plannedHours', header: 'Horas Planejadas', format: numFmt },
  { key: 'actualHours', header: 'Horas Reais', format: numFmt },
  { key: 'varianceHours', header: 'Variação (h)', format: numFmt },
  { key: 'startDate', header: 'Início', format: dateFmt },
  { key: 'dueDate', header: 'Prazo', format: dateFmt },
  { key: 'completionDate', header: 'Fim', format: dateFmt },
  { key: 'status', header: 'Status' },
  { key: 'observations', header: 'Observações' },
  { key: 'updatedAt', header: 'Última Atualização', format: dateFmt },
];

router.get('/export', requirePermission(PERMISSIONS.REPORTS_EXPORT), async (req, res, next) => {
  try {
    const { where, params, filtersEcho } = await buildActionFilters(req.query, req.user);
    const rows = await db.all(`
      SELECT a.*, p.name AS project_name, p.created_by_user_id AS project_created_by, ar.name AS area_name, au.name AS assignee_name,
             ah.planned_hours_total, ah.actual_hours_total
      ${BASE_FROM}
      WHERE ${where}
      ORDER BY a.business_id ASC
    `, ...params);
    const shaped = rows.map(shapeAction).map((r) => ({ ...r, projectName: r.project.name, areaName: r.area.name }));

    const format = (req.query.format || 'xlsx').toLowerCase();
    await auditService.record({ entityType: 'EXPORT', entityId: 'actions', actionType: 'EXPORT', newValue: { format, filters: filtersEcho }, actor: req.user, req });

    if (format === 'csv') {
      const csv = toCSV(shaped, EXPORT_COLUMNS);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="acoes.csv"');
      return res.send(Buffer.from(csv, 'utf8'));
    }
    const buf = await toXLSXBuffer(shaped, EXPORT_COLUMNS, 'Ações', filtersEcho);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="acoes.xlsx"');
    res.send(Buffer.from(buf));
  } catch (err) { next(err); }
});

// ------------------------------------------------------------------------
// GET one
// ------------------------------------------------------------------------
async function loadActionOr404(uuidOrBusinessId) {
  const isNumeric = /^\d+$/.test(uuidOrBusinessId);
  const row = isNumeric
    ? await db.get(`${SINGLE_ACTION_SELECT} WHERE a.business_id = ?`, Number(uuidOrBusinessId))
    : await db.get(`${SINGLE_ACTION_SELECT} WHERE a.uuid = ?`, uuidOrBusinessId);
  return row;
}

// ------------------------------------------------------------------------
// META: distinct reference months present in the data (for filter UI)
// ------------------------------------------------------------------------
router.get('/meta/ref-months', async (req, res, next) => {
  try {
    const { where, params } = await buildActionFilters({}, req.user);
    const rows = await db.all(`SELECT DISTINCT a.ref_month FROM actions a WHERE ${where} ORDER BY a.ref_month DESC`, ...params);
    res.json({ items: rows.map((r) => r.ref_month) });
  } catch (err) { next(err); }
});

router.get('/:id', async (req, res, next) => {
  try {
    const row = await loadActionOr404(req.params.id);
    if (!row || (row.deleted_at && !['ADMIN', 'AUDITOR'].includes(req.user.role_key))) {
      throw new AppError(404, 'NOT_FOUND', 'Ação não encontrada.');
    }
    if (!(await canAccessProject(req.user, row.project_id))) throw new AppError(403, 'FORBIDDEN', 'Você não tem acesso a esta ação.');
    const scopedAreas = await allowedAreaIds(req.user);
    if (scopedAreas !== null && !scopedAreas.includes(row.area_id)) throw new AppError(403, 'FORBIDDEN', 'Você não tem acesso a esta ação.');

    const timeline = await db.all(`
      SELECT * FROM audit_log WHERE entity_type = 'ACTION' AND entity_id = ? ORDER BY created_at DESC
    `, row.uuid);
    const comments = await db.all(`
      SELECT c.*, u.name AS author_name FROM comments c JOIN users u ON u.id = c.author_id
      WHERE c.action_uuid = ? ORDER BY c.created_at DESC
    `, row.uuid);
    const attachments = await db.all(`
      SELECT id, original_name, mime_type, size_bytes, created_at, uploaded_by FROM attachments
      WHERE action_uuid = ? ORDER BY created_at DESC
    `, row.uuid);
    const timeEntries = await db.all(`
      SELECT te.*, u.name AS user_name FROM time_entries te LEFT JOIN users u ON u.id = te.user_id
      WHERE te.action_uuid = ? ORDER BY te.entry_date DESC, te.id DESC
    `, row.uuid);

    res.json({ ...shapeAction(row), timeline, comments, attachments, timeEntries });
  } catch (err) { next(err); }
});

// ------------------------------------------------------------------------
// CREATE
// ------------------------------------------------------------------------
const createSchema = z.object({
  projectId: z.number(),
  areaId: z.number(),
  refMonth: z.string({ error: 'Informe o mês de referência.' }).refine(isValidRefMonth, REF_MONTH_MESSAGE),
  description: z.string().min(3, 'Descreva a ação com ao menos 3 caracteres.'),
  responsibleName: z.string().optional().nullable(),
  unassigned: z.boolean().optional(),
  assigneeUserId: z.number().optional().nullable(),
  plannedHours: z.number().nonnegative().optional().nullable(),
  startDate: dateField('Data de início').optional().nullable(),
  dueDate: dateField('Prazo').optional().nullable(),
  completionDate: dateField('Data de conclusão').optional().nullable(),
  status: z.enum(VALID_STATUSES),
  observations: z.string().optional().nullable(),
  cancellationReason: z.string().optional().nullable(),
});

router.post('/', async (req, res, next) => {
  try {
    const body = createSchema.parse(req.body);
    checkActionDateOrder(body);
    if (!(await canCreateActionIn(req.user, body.projectId))) throw new AppError(403, 'FORBIDDEN', 'Você não pode adicionar ações neste projeto.');
    if (!body.responsibleName && !body.assigneeUserId && !body.unassigned) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Informe um responsável ou marque explicitamente como "sem responsável".');
    }
    if (body.status === 'CONCLUÍDO' && !body.completionDate) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Ações concluídas exigem a data de conclusão.');
    }
    if (body.status === 'CANCELADO' && !body.cancellationReason) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Informe o motivo do cancelamento.');
    }
    assertValidActionDates(body);

    const uuid = uuidv4();
    const businessId = await nextBusinessId();
    const refMonth = normalizeRefMonth(body.refMonth);
    const personId = await getUserByNameOrCreatePerson(body.responsibleName);

    await db.run(`
      INSERT INTO actions (
        uuid, business_id, project_id, ref_month, ref_month_raw, area_id, description,
        responsible_name, person_id, assignee_user_id, planned_hours, start_date, due_date,
        completion_date, status, observations, cancellation_reason, source, created_by, updated_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'MANUAL', ?, ?)
    `,
      uuid, businessId, body.projectId, refMonth, refMonth, body.areaId, body.description,
      body.responsibleName || null, personId, body.assigneeUserId || null, body.plannedHours ?? null,
      body.startDate || null, body.dueDate || null, body.completionDate || null, body.status,
      body.observations || null, body.cancellationReason || null, req.user.id, req.user.id
    );

    await auditService.record({ entityType: 'ACTION', entityId: uuid, businessId, projectId: body.projectId, actionType: 'CREATE', actor: req.user, req, newValue: body });

    const row = await loadActionOr404(uuid);
    res.status(201).json(shapeAction(row));
  } catch (err) { next(err); }
});

// ------------------------------------------------------------------------
// UPDATE
// ------------------------------------------------------------------------
const updateSchema = z.object({
  projectId: z.number().optional(),
  areaId: z.number().optional(),
  refMonth: z.string().refine(isValidRefMonth, REF_MONTH_MESSAGE).optional(),
  description: z.string().min(3).optional(),
  responsibleName: z.string().optional().nullable(),
  unassigned: z.boolean().optional(),
  assigneeUserId: z.number().optional().nullable(),
  plannedHours: z.number().nonnegative().optional().nullable(),
  startDate: dateField('Data de início').optional().nullable(),
  dueDate: dateField('Prazo').optional().nullable(),
  completionDate: dateField('Data de conclusão').optional().nullable(),
  status: z.enum(VALID_STATUSES).optional(),
  observations: z.string().optional().nullable(),
  cancellationReason: z.string().optional().nullable(),
  statusChangeReason: z.string().optional().nullable(),
  legacyHoursConfirmed: z.boolean().optional(),
});

const EDITABLE_FIELD_MAP = {
  projectId: 'project_id', areaId: 'area_id', description: 'description',
  responsibleName: 'responsible_name', assigneeUserId: 'assignee_user_id',
  plannedHours: 'planned_hours', startDate: 'start_date', dueDate: 'due_date',
  completionDate: 'completion_date', status: 'status', observations: 'observations',
  cancellationReason: 'cancellation_reason', legacyHoursConfirmed: 'legacy_hours_confirmed',
};

router.patch('/:id', async (req, res, next) => {
  try {
    const before = await loadActionOr404(req.params.id);
    if (!before || before.deleted_at) throw new AppError(404, 'NOT_FOUND', 'Ação não encontrada.');
    if (!(await canAccessProject(req.user, before.project_id))) throw new AppError(403, 'FORBIDDEN', 'Você não tem acesso a esta ação.');

    if (!(await canEditAction(req.user, before))) {
      throw new AppError(403, 'FORBIDDEN', 'Você só pode editar ações atribuídas a você ou de projetos que você criou.');
    }

    const body = updateSchema.parse(req.body);
    if (body.projectId !== undefined && body.projectId !== before.project_id && !(await canAccessProject(req.user, body.projectId))) {
      throw new AppError(403, 'FORBIDDEN', 'Você não tem acesso ao projeto de destino.');
    }
    if (body.unassigned) { body.responsibleName = null; body.assigneeUserId = null; }
    for (const k of ['startDate', 'dueDate', 'completionDate']) if (body[k] === '') body[k] = null;

    checkActionDateOrder({
      startDate: body.startDate !== undefined ? body.startDate : before.start_date,
      dueDate: body.dueDate !== undefined ? body.dueDate : before.due_date,
      completionDate: body.completionDate !== undefined ? body.completionDate : before.completion_date,
    }, new Set(['startDate', 'dueDate', 'completionDate'].filter((field) => body[field] !== undefined)));

    const nextStatus = body.status || before.status;
    if (nextStatus === 'CONCLUÍDO') {
      const completion = body.completionDate !== undefined ? body.completionDate : before.completion_date;
      if (!completion) throw new AppError(400, 'VALIDATION_ERROR', 'Ações concluídas exigem a data de conclusão.');
    }
    if (nextStatus === 'CANCELADO') {
      const reason = body.cancellationReason !== undefined ? body.cancellationReason : before.cancellation_reason;
      if (!reason) throw new AppError(400, 'VALIDATION_ERROR', 'Informe o motivo do cancelamento.');
    }
    if (before.status === 'CONCLUÍDO' && body.status && body.status !== 'CONCLUÍDO' && !body.statusChangeReason) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Informe o motivo para reabrir uma ação concluída.');
    }
    // Validate dates only when the request touches one of them, against the
    // merged (stored + new) values, so legacy imported rows with historical
    // inconsistencies can still have other fields edited.
    if (['startDate', 'dueDate', 'completionDate'].some((k) => body[k] !== undefined)) {
      assertValidActionDates({
        startDate: body.startDate !== undefined ? body.startDate : before.start_date,
        dueDate: body.dueDate !== undefined ? body.dueDate : before.due_date,
        completionDate: body.completionDate !== undefined ? body.completionDate : before.completion_date,
      });
    }

    // Moving an action into a project is the same as adding one there.
    if (body.projectId !== undefined && body.projectId !== before.project_id && !(await canCreateActionIn(req.user, body.projectId))) {
      throw new AppError(403, 'FORBIDDEN', 'Você não pode adicionar ações no projeto de destino.');
    }

    if (body.responsibleName !== undefined) {
      body._personId = await getUserByNameOrCreatePerson(body.responsibleName);
    }

    const sets = [];
    const params = [];
    for (const [key, col] of Object.entries(EDITABLE_FIELD_MAP)) {
      if (body[key] !== undefined) {
        sets.push(`${col} = ?`);
        params.push(typeof body[key] === 'boolean' ? (body[key] ? 1 : 0) : body[key]);
      }
    }
    if (body._personId !== undefined) { sets.push('person_id = ?'); params.push(body._personId); }
    if (body.refMonth) {
      const rm = normalizeRefMonth(body.refMonth);
      sets.push('ref_month = ?, ref_month_raw = ?'); params.push(rm, rm);
    }
    if (!sets.length) return res.json(shapeAction(before));

    sets.push('updated_by = ?', 'updated_at = ?');
    params.push(req.user.id, nowISO());
    params.push(before.uuid);

    await db.run(`UPDATE actions SET ${sets.join(', ')} WHERE uuid = ?`, ...params);

    const after = { ...before, ...Object.fromEntries(Object.entries(EDITABLE_FIELD_MAP).filter(([k]) => body[k] !== undefined).map(([k, col]) => [col, body[k]])) };
    if (body.refMonth) after.ref_month = normalizeRefMonth(body.refMonth);
    await auditService.recordDiff({
      entityType: 'ACTION', entityId: before.uuid, businessId: before.business_id, projectId: before.project_id,
      before, after, fieldsToTrack: [...Object.values(EDITABLE_FIELD_MAP), 'ref_month'], actor: req.user, req,
    });
    if (body.statusChangeReason) {
      await auditService.record({ entityType: 'ACTION', entityId: before.uuid, businessId: before.business_id, projectId: before.project_id, actionType: 'STATUS_CHANGE_REASON', newValue: body.statusChangeReason, actor: req.user, req });
    }

    const row = await loadActionOr404(before.uuid);
    res.json(shapeAction(row));
  } catch (err) { next(err); }
});

// ------------------------------------------------------------------------
// Horas reais direto no grid: grava o TOTAL desejado. A diferença para a soma
// dos lançamentos reais aprovados fica num único lançamento de ajuste da ação
// (criado ou atualizado aqui), aprovado na hora. Só Admin / Gerente de Projeto,
// para o total na tela ser sempre o que foi digitado (o lançamento de um
// Colaborador ficaria pendente de aprovação).
// ------------------------------------------------------------------------
const GRID_ADJUSTMENT_NOTE = 'Ajuste de horas reais pelo grid de ações';
const actualHoursSchema = z.object({
  actualHours: z.number({ error: 'Informe as horas reais.' }).nonnegative('As horas reais não podem ser negativas.').max(100000),
});

router.put('/:id/actual-hours', requirePermission(PERMISSIONS.HOURS_EDIT), async (req, res, next) => {
  try {
    const before = await loadActionOr404(req.params.id);
    if (!before || before.deleted_at) throw new AppError(404, 'NOT_FOUND', 'Ação não encontrada.');
    if (!(await canAccessProject(req.user, before.project_id))) throw new AppError(403, 'FORBIDDEN', 'Você não tem acesso a esta ação.');
    if (!['ADMIN', 'PROJECT_MANAGER'].includes(req.user.role_key)) {
      throw new AppError(403, 'FORBIDDEN', 'Só administradores e gerentes de projeto alteram as horas reais pelo grid. Lance as horas na ação.');
    }
    const { actualHours } = actualHoursSchema.parse(req.body);
    const target = Math.round(actualHours * 100) / 100;
    const previous = Number(before.actual_hours_total) || 0;

    await db.transaction(async (tx) => {
      const adjustment = await tx.get(
        `SELECT * FROM time_entries WHERE action_uuid = ? AND type = 'ACTUAL' AND note = ? ORDER BY id LIMIT 1`,
        before.uuid, GRID_ADJUSTMENT_NOTE
      );
      const others = await tx.get(
        `SELECT COALESCE(SUM(hours), 0) AS total FROM time_entries
         WHERE action_uuid = ? AND type = 'ACTUAL' AND approval_status = 'APPROVED' AND id <> ?`,
        before.uuid, adjustment ? adjustment.id : -1
      );
      const hours = Math.round((target - Number(others.total)) * 100) / 100;
      const today = nowISO().slice(0, 10);
      if (adjustment) {
        await tx.run(
          `UPDATE time_entries SET hours = ?, approval_status = 'APPROVED', entry_date = ?, user_id = ?, updated_at = ? WHERE id = ?`,
          hours, today, req.user.id, nowISO(), adjustment.id
        );
      } else {
        await tx.run(`
          INSERT INTO time_entries (action_uuid, user_id, entry_date, hours, type, note, approval_status, created_by)
          VALUES (?, ?, ?, ?, 'ACTUAL', ?, 'APPROVED', ?)
        `, before.uuid, req.user.id, today, hours, GRID_ADJUSTMENT_NOTE, req.user.id);
      }
      await tx.run('UPDATE actions SET updated_by = ?, updated_at = ? WHERE uuid = ?', req.user.id, nowISO(), before.uuid);
    });

    await auditService.record({
      entityType: 'ACTION', entityId: before.uuid, businessId: before.business_id, projectId: before.project_id,
      actionType: 'UPDATE', fieldName: 'actual_hours', oldValue: previous, newValue: target, actor: req.user, req,
    });

    const row = await loadActionOr404(before.uuid);
    res.json(shapeAction(row));
  } catch (err) { next(err); }
});

// ------------------------------------------------------------------------
// Reescrever descrição com IA (Melhoria 5) — devolve apenas uma SUGESTÃO;
// quem usa decide se aplica (edita o campo Descrição e salva normalmente).
// ------------------------------------------------------------------------
const rewriteSchema = z.object({ text: z.string().min(3).max(8000).optional() });

router.post('/:id/rewrite-description', async (req, res, next) => {
  try {
    const before = await loadActionOr404(req.params.id);
    if (!before || before.deleted_at) throw new AppError(404, 'NOT_FOUND', 'Ação não encontrada.');
    if (!(await canAccessProject(req.user, before.project_id))) throw new AppError(403, 'FORBIDDEN', 'Você não tem acesso a esta ação.');

    if (!(await canEditAction(req.user, before))) {
      throw new AppError(403, 'FORBIDDEN', 'Você só pode editar ações atribuídas a você ou de projetos que você criou.');
    }

    const body = rewriteSchema.parse(req.body || {});
    const sourceText = (body.text ?? before.description ?? '').trim();
    if (!sourceText) throw new AppError(400, 'VALIDATION_ERROR', 'Não há texto para reescrever.');

    const suggestion = await aiService.rewriteDescription(sourceText);
    res.json({ suggestion });
  } catch (err) { next(err); }
});

// ------------------------------------------------------------------------
// SOFT DELETE (admin only)
// ------------------------------------------------------------------------
router.delete('/:id', requirePermission(PERMISSIONS.ACTIONS_DELETE), async (req, res, next) => {
  try {
    const before = await loadActionOr404(req.params.id);
    if (!before || before.deleted_at) throw new AppError(404, 'NOT_FOUND', 'Ação não encontrada.');
    await db.run('UPDATE actions SET deleted_at = ?, updated_by = ?, updated_at = ? WHERE uuid = ?',
      nowISO(), req.user.id, nowISO(), before.uuid);
    await auditService.record({ entityType: 'ACTION', entityId: before.uuid, businessId: before.business_id, projectId: before.project_id, actionType: 'DELETE', actor: req.user, req });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// ------------------------------------------------------------------------
// Comments
// ------------------------------------------------------------------------
router.post('/:id/comments', requirePermission(PERMISSIONS.COMMENTS_CREATE), async (req, res, next) => {
  try {
    const action = await loadActionOr404(req.params.id);
    if (!action || action.deleted_at) throw new AppError(404, 'NOT_FOUND', 'Ação não encontrada.');
    if (!(await canAccessProject(req.user, action.project_id))) throw new AppError(403, 'FORBIDDEN', 'Sem acesso.');
    const body = z.object({ body: z.string().min(1) }).parse(req.body);
    const info = await db.run('INSERT INTO comments (action_uuid, author_id, body) VALUES (?, ?, ?) RETURNING id', action.uuid, req.user.id, body.body);
    await auditService.record({ entityType: 'ACTION', entityId: action.uuid, businessId: action.business_id, projectId: action.project_id, actionType: 'COMMENT', newValue: body.body, actor: req.user, req });
    res.status(201).json({ id: info.lastInsertRowid });
  } catch (err) { next(err); }
});

// ------------------------------------------------------------------------
// Attachments
// ------------------------------------------------------------------------
// Files are stored in Postgres (attachments.content): the Render web
// service's disk is wiped on every deploy/restart. UPLOAD_DIR is only read
// for older attachments saved there before that change.
const UPLOAD_DIR = path.join(__dirname, '..', '..', 'data', 'uploads');

const ALLOWED_MIME = new Set([
  'application/pdf', 'image/png', 'image/jpeg', 'image/gif',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/csv', 'text/plain',
]);

// Types a browser can show by itself, so "Abrir" opens them in a tab.
const INLINE_MIME = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'text/plain', 'text/csv']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_MIME.has(file.mimetype)) return cb(new AppError(400, 'INVALID_FILE_TYPE', 'Tipo de arquivo não permitido.'));
    cb(null, true);
  },
});

// multer reads the multipart filename as latin1; browsers send UTF-8.
function decodeOriginalName(name) {
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('\uFFFD') ? name : decoded;
}

router.post('/:id/attachments', requirePermission(PERMISSIONS.ATTACHMENTS_CREATE), upload.single('file'), async (req, res, next) => {
  try {
    const action = await loadActionOr404(req.params.id);
    if (!action || action.deleted_at) throw new AppError(404, 'NOT_FOUND', 'Ação não encontrada.');
    if (!(await canAccessProject(req.user, action.project_id))) throw new AppError(403, 'FORBIDDEN', 'Sem acesso.');
    if (!req.file) throw new AppError(400, 'VALIDATION_ERROR', 'Nenhum arquivo enviado.');

    const originalName = decodeOriginalName(req.file.originalname);
    const ext = path.extname(originalName).slice(0, 10);
    const info = await db.run(`
      INSERT INTO attachments (action_uuid, original_name, stored_name, mime_type, size_bytes, uploaded_by, content)
      VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id
    `, action.uuid, originalName, `${crypto.randomUUID()}${ext}`, req.file.mimetype, req.file.size, req.user.id, req.file.buffer);

    await auditService.record({ entityType: 'ACTION', entityId: action.uuid, businessId: action.business_id, projectId: action.project_id, actionType: 'ATTACHMENT_ADDED', newValue: originalName, actor: req.user, req });
    res.status(201).json({ id: info.lastInsertRowid, name: originalName });
  } catch (err) { next(err); }
});

router.get('/:id/attachments', async (req, res, next) => {
  try {
    const action = await loadActionOr404(req.params.id);
    if (!action || action.deleted_at) throw new AppError(404, 'NOT_FOUND', 'Ação não encontrada.');
    if (!(await canAccessProject(req.user, action.project_id))) throw new AppError(403, 'FORBIDDEN', 'Sem acesso.');
    const items = await db.all(`
      SELECT id, original_name, mime_type, size_bytes, created_at FROM attachments
      WHERE action_uuid = ? ORDER BY created_at DESC
    `, action.uuid);
    res.json({ items });
  } catch (err) { next(err); }
});

// ?inline=1 opens the file in the browser (PDF, images, text) instead of
// downloading it.
router.get('/:id/attachments/:attachmentId/download', async (req, res, next) => {
  try {
    const action = await loadActionOr404(req.params.id);
    if (!action) throw new AppError(404, 'NOT_FOUND', 'Ação não encontrada.');
    if (!(await canAccessProject(req.user, action.project_id))) throw new AppError(403, 'FORBIDDEN', 'Sem acesso.');
    const att = await db.get('SELECT * FROM attachments WHERE id = ? AND action_uuid = ?', Number(req.params.attachmentId), action.uuid);
    if (!att) throw new AppError(404, 'NOT_FOUND', 'Anexo não encontrado.');

    const inline = req.query.inline === '1' && INLINE_MIME.has(att.mime_type);
    if (att.content) {
      res.attachment(att.original_name);
      if (inline) res.setHeader('Content-Disposition', res.get('Content-Disposition').replace(/^attachment/, 'inline'));
      res.type(att.mime_type || 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.send(att.content);
    }
    const filePath = path.join(UPLOAD_DIR, att.stored_name);
    if (!fs.existsSync(filePath)) throw new AppError(404, 'NOT_FOUND', 'O arquivo deste anexo não está mais disponível no servidor. Envie-o novamente.');
    if (inline) return res.sendFile(filePath, { headers: { 'Content-Type': att.mime_type, 'Content-Disposition': 'inline' } });
    res.download(filePath, att.original_name);
  } catch (err) { next(err); }
});

module.exports = router;
