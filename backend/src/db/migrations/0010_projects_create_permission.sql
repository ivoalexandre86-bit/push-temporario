-- Every role except the read-only ones (VIEWER, AUDITOR) can create projects. Existing databases
-- only: on an empty one `npm run seed` inserts this from src/permissions.js.
INSERT INTO permissions (key)
SELECT 'projects.create' WHERE EXISTS (SELECT 1 FROM roles)
ON CONFLICT (key) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r CROSS JOIN permissions p
WHERE p.key = 'projects.create' AND r.key IN ('ADMIN', 'PROJECT_MANAGER', 'CONTRIBUTOR')
ON CONFLICT (role_id, permission_id) DO NOTHING;
