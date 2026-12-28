const db = require('../db/connection');
const { GLOBAL_SCOPE_ROLES, PERMISSIONS } = require('../permissions');

const permCache = new Map();
async function roleHasPermission(roleKey, permissionKey) {
  let set = permCache.get(roleKey);
  if (!set) {
    const rows = await db.all(
      `SELECT p.key FROM permissions p
       JOIN role_permissions rp ON rp.permission_id = p.id
       JOIN roles r ON r.id = rp.role_id
       WHERE r.key = ?`,
      roleKey
    );
    set = new Set(rows.map((r) => r.key));
    permCache.set(roleKey, set);
  }
  return set.has(permissionKey);
}

/** Express middleware factory: 403s unless req.user's role grants `permissionKey`. */
function requirePermission(permissionKey) {
  return async (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'NOT_AUTHENTICATED', message: 'Sessão não encontrada.' });
    }
    if (!(await roleHasPermission(req.user.role_key, permissionKey))) {
      return res.status(403).json({
        error: 'FORBIDDEN',
        message: 'Você não tem permissão para executar esta ação.',
      });
    }
    next();
  };
}

/** True when the user's role is exempt from project/area scoping (Admin, Auditor). */
function hasGlobalScope(user) {
  return GLOBAL_SCOPE_ROLES.has(user.role_key);
}

/**
 * Returns the set of project IDs a user is allowed to see, or null meaning "all".
 * Admins (and Auditors) see every project; everyone else sees the projects
 * they are linked to (user_project_scope), manage (projects.manager_user_id)
 * or created (projects.created_by_user_id).
 */
async function allowedProjectIds(user) {
  if (hasGlobalScope(user)) return null;
  const rows = await db.all(`
    SELECT project_id FROM user_project_scope WHERE user_id = ?
    UNION
    SELECT id AS project_id FROM projects WHERE manager_user_id = ? OR created_by_user_id = ?
  `, user.id, user.id, user.id);
  return rows.map((r) => r.project_id).sort((a, b) => a - b);
}

/** The inverse of allowedProjectIds: active users who can see a project. */
async function usersWithProjectAccess(projectId) {
  const globalRoles = [...GLOBAL_SCOPE_ROLES];
  return db.all(`
    SELECT u.id, u.name, u.email
    FROM users u JOIN roles r ON r.id = u.role_id
    WHERE u.active = 1 AND (
      r.key IN (${globalRoles.map(() => '?').join(',')})
      OR EXISTS (SELECT 1 FROM user_project_scope s WHERE s.user_id = u.id AND s.project_id = ?)
      OR EXISTS (SELECT 1 FROM projects p WHERE p.id = ? AND (p.manager_user_id = u.id OR p.created_by_user_id = u.id))
    )
    ORDER BY u.name
  `, ...globalRoles, projectId, projectId);
}

/** Returns the set of area IDs a user is allowed to see, or null meaning "all" (no restriction configured). */
async function allowedAreaIds(user) {
  if (hasGlobalScope(user)) return null;
  const rows = (await db.all('SELECT area_id FROM user_area_scope WHERE user_id = ?', user.id)).map((r) => r.area_id);
  return rows.length ? rows : null; // empty area scope = not restricted by area (project scope still applies)
}

/** Throws-free check used by route handlers before returning/mutating a single action. */
async function canAccessProject(user, projectId) {
  const ids = await allowedProjectIds(user);
  if (ids === null) return true;
  return ids.includes(projectId);
}

/**
 * Who may add actions to a project: roles with actions.create, in any project
 * they can access; roles that can only create projects (Colaborador), just in
 * the projects they created themselves.
 */
async function canCreateActionIn(user, projectId) {
  if (await roleHasPermission(user.role_key, PERMISSIONS.ACTIONS_CREATE)) return canAccessProject(user, projectId);
  if (!(await roleHasPermission(user.role_key, PERMISSIONS.PROJECTS_CREATE))) return false;
  return createdProject(user, projectId);
}

async function createdProject(user, projectId) {
  return !!(await db.get('SELECT id FROM projects WHERE id = ? AND created_by_user_id = ?', projectId, user.id));
}

/**
 * Who may edit an action (raw row) and log hours on it: roles with
 * actions.edit_any, in any project they can access; roles with
 * actions.edit_assigned (Colaborador), when the action is assigned to them or
 * belongs to a project they created.
 */
async function canEditAction(user, action) {
  if (!(await canAccessProject(user, action.project_id))) return false;
  if (await roleHasPermission(user.role_key, PERMISSIONS.ACTIONS_EDIT_ANY)) return true;
  if (!(await roleHasPermission(user.role_key, PERMISSIONS.ACTIONS_EDIT_ASSIGNED))) return false;
  return action.assignee_user_id === user.id || createdProject(user, action.project_id);
}

module.exports = {
  requirePermission,
  roleHasPermission,
  hasGlobalScope,
  allowedProjectIds,
  usersWithProjectAccess,
  allowedAreaIds,
  canAccessProject,
  canCreateActionIn,
  canEditAction,
};
