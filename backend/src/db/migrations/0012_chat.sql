-- Conversas (chat): entre duas pessoas, de um projeto ou de uma equipe.
-- Quem participa das conversas de projeto e de equipe NÃO é gravado aqui: é
-- calculado na hora pelo acesso ao projeto / membros da equipe (ver
-- src/services/chatService.js), então entrar ou sair vale imediatamente.
CREATE TABLE chat_conversations (
  id          SERIAL PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('DIRECT', 'PROJECT', 'TEAM')),
  user_a_id   INTEGER REFERENCES users(id) ON DELETE CASCADE,   -- DIRECT: menor id do par
  user_b_id   INTEGER REFERENCES users(id) ON DELETE CASCADE,   -- DIRECT: maior id do par
  project_id  INTEGER UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  team_id     INTEGER UNIQUE REFERENCES teams(id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
  UNIQUE (user_a_id, user_b_id),
  CHECK (
    (kind = 'DIRECT' AND user_a_id IS NOT NULL AND user_b_id IS NOT NULL AND user_a_id < user_b_id AND project_id IS NULL AND team_id IS NULL)
    OR (kind = 'PROJECT' AND project_id IS NOT NULL AND team_id IS NULL AND user_a_id IS NULL AND user_b_id IS NULL)
    OR (kind = 'TEAM' AND team_id IS NOT NULL AND project_id IS NULL AND user_a_id IS NULL AND user_b_id IS NULL)
  )
);
CREATE INDEX idx_chat_conversations_user_b ON chat_conversations(user_b_id);

CREATE TABLE chat_messages (
  id               SERIAL PRIMARY KEY,
  conversation_id  INTEGER NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  author_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body             TEXT NOT NULL,          -- esvaziado quando o autor apaga a mensagem
  created_at       TEXT NOT NULL DEFAULT (to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
  deleted_at       TEXT
);
CREATE INDEX idx_chat_messages_conversation ON chat_messages(conversation_id, id);

-- Até onde cada pessoa leu cada conversa (contador de não lidas).
CREATE TABLE chat_reads (
  conversation_id  INTEGER NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_id     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, user_id)
);
