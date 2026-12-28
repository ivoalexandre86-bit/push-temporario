-- Cadastro de equipe (Configurações > Equipe): dados de cada responsável.
-- Todos opcionais, porque os responsáveis importados só têm o nome.
ALTER TABLE people ADD COLUMN IF NOT EXISTS job_title TEXT;
ALTER TABLE people ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE people ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE people ADD COLUMN IF NOT EXISTS area_id INTEGER REFERENCES areas(id);

-- Equipes: grupos de pessoas com nome. O login de cada pessoa fica em
-- people.user_id (0001).
CREATE TABLE IF NOT EXISTS teams (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
);

CREATE TABLE IF NOT EXISTS team_members (
  team_id     INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  person_id   INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, person_id)
);
CREATE INDEX IF NOT EXISTS idx_team_members_person ON team_members(person_id);
